// Resolve each external request through the desktop's Chromium session. Keep the
// Node transports for streaming, cancellation, headers and per-model TLS settings.
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { once } from 'node:events';

type Resolver = (url: string) => Promise<string>;
const local = new net.BlockList();
for (const [address, mask] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
  ['0.0.0.0', 32],
] as const)
  local.addSubnet(address, mask);
local.addSubnet('fe80::', 10, 'ipv6');
local.addSubnet('fc00::', 7, 'ipv6');
local.addAddress('::1', 'ipv6');
local.addAddress('::', 'ipv6');

function hostname(host: string) {
  return host
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
}

export function isDirectHost(host: string): boolean {
  const name = hostname(host);
  if (!name || name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local')) return true;
  return net.isIP(name) !== 0 && local.check(name, net.isIPv6(name) ? 'ipv6' : 'ipv4');
}

function desktopResolver(): Resolver | undefined {
  // Standalone Node tools have no Chromium session.
  if (!process.versions.electron) return;
  return async (url) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const session = require('electron').session.defaultSession;
    return session.resolveProxy(url);
  };
}

function endpoint(entry: string) {
  const match = /^(PROXY|HTTP|HTTPS|SOCKS5)\s+(\[[^\]]+\]|[^:\s]+):(\d+)$/i.exec(entry);
  if (!match || +match[3] < 1 || +match[3] > 65535) throw new Error('Unsupported system proxy route');
  return { type: match[1].toUpperCase(), host: hostname(match[2]), port: +match[3] };
}

function connectTunnel(proxy: ReturnType<typeof endpoint>, authority: string, signal: AbortSignal) {
  return new Promise<net.Socket>((resolve, reject) => {
    const transport = proxy.type === 'HTTPS' ? https : http;
    const req = transport.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: { Host: authority },
      agent: false,
      signal,
    });
    req.once('error', reject);
    req.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error('System proxy CONNECT failed with HTTP ' + res.statusCode));
        return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}

async function socksTunnel(proxy: ReturnType<typeof endpoint>, host: string, port: number, signal: AbortSignal) {
  const socket = net.connect({ host: proxy.host, port: proxy.port });
  const abort = () => socket.destroy(new Error('System proxy timed out'));
  signal.addEventListener('abort', abort, { once: true });
  const chunks = socket.iterator({ destroyOnReturn: false });
  let pending = Buffer.alloc(0);
  const read = async (size: number): Promise<Buffer> => {
    while (pending.length < size) {
      const chunk = await chunks.next();
      if (chunk.done) throw new Error('SOCKS5 proxy closed');
      pending = Buffer.concat([pending, chunk.value]);
    }
    const bytes = pending.subarray(0, size);
    pending = pending.subarray(size);
    return bytes;
  };
  try {
    await once(socket, 'connect', { signal });
    socket.write(Buffer.from([5, 1, 0]));
    const greeting = await read(2);
    if (greeting[0] !== 5 || greeting[1] !== 0) throw new Error('SOCKS5 requires an unauthenticated proxy');
    const domain = Buffer.from(host);
    if (domain.length > 255) throw new Error('SOCKS5 hostname too long');
    socket.write(Buffer.from([5, 1, 0, 3, domain.length, ...domain, port >> 8, port & 255]));
    const [version, status, , type] = await read(4);
    if (version !== 5 || status !== 0) throw new Error('SOCKS5 connection failed: ' + status);
    const length = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? (await read(1))[0] : 0;
    if (!length) throw new Error('Invalid SOCKS5 response');
    await read(length + 2);
    await chunks.return?.();
    if (pending.length) socket.unshift(pending);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function openRoute(url: URL, resolver: Resolver) {
  const signal = AbortSignal.timeout(15000);
  const host = hostname(url.hostname);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  // Do not pass API keys from the query string to a PAC script.
  const routes = await Promise.race([
    resolver(url.origin + url.pathname),
    once(signal, 'abort').then(() => {
      throw new Error('System proxy resolution timed out');
    }),
  ]);
  let failure = new Error('Empty system proxy decision');
  for (const entry of routes
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    signal.throwIfAborted();
    if (/^DIRECT$/i.test(entry)) return undefined;
    try {
      const proxy = endpoint(entry);
      return await (proxy.type === 'SOCKS5'
        ? socksTunnel(proxy, host, port, signal)
        : connectTunnel(proxy, url.hostname + ':' + port, signal));
    } catch (error) {
      failure = error as Error;
    }
  }
  throw failure;
}

export function getSystemProxyAgent(
  target: URL | string,
  fresh = false,
  resolver = desktopResolver(),
): http.Agent | false | undefined {
  const url = new URL(target);
  if (!resolver || isDirectHost(url.hostname)) return fresh ? false : undefined;
  // A one-request agent prevents a pooled connection from outliving a PAC
  // decision and guarantees a fresh tunnel on a transport retry.
  const secure = url.protocol === 'https:';
  const agent = secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  const direct = agent.createConnection.bind(agent);
  agent.createConnection = (options, done) => {
    void openRoute(url, resolver).then(
      (socket) => {
        try {
          if (!socket) return done(null, direct(options));
          if (!secure) return done(null, socket);
          const host = hostname(url.hostname);
          const connection = tls.connect({
            ...(options as tls.ConnectionOptions),
            socket,
            servername: net.isIP(host) ? undefined : host,
          });
          done(null, connection);
        } catch (error) {
          socket?.destroy();
          done(error as Error, undefined);
        }
      },
      (error) => done(error, undefined),
    );
    return undefined;
  };
  return agent;
}
