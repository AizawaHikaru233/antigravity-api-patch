import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { getSystemProxyAgent, isDirectHost } from '../proxy/systemProxy';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function listen(server: http.Server | https.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (!address || typeof address === 'string') reject(new Error('No test server port'));
      else resolve(address.port);
    });
  });
}

function close(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('system proxy resolution', () => {
  it('keeps loopback and private targets direct', () => {
    expect(isDirectHost('127.0.0.1')).toBe(true);
    expect(isDirectHost('localhost')).toBe(true);
    expect(isDirectHost('192.168.31.6')).toBe(true);
    expect(isDirectHost('10.0.0.2')).toBe(true);
    expect(isDirectHost('example.com')).toBe(false);
  });
});

describe('desktop proxy routing', () => {
  it('CONNECT-tunnels HTTPS through the resolved proxy', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'agy-system-proxy-'));
    directories.push(directory);
    const keyPath = path.join(directory, 'key.pem');
    const certPath = path.join(directory, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:model.example,IP:127.0.0.1',
      ],
      { stdio: 'ignore' },
    );

    const target = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (_req, res) => {
        res.setHeader('Connection', 'close');
        res.end('proxied-ok');
      },
    );
    const targetPort = await listen(target);

    const sockets: { destroy(): void }[] = [];
    let connects = 0;
    const proxy = http.createServer((_req, res) => {
      res.writeHead(502);
      res.end();
    });
    proxy.on('connect', (req, client, head) => {
      expect(req.url).toBe('model.example:443');
      connects += 1;
      const host = '127.0.0.1';
      const port = targetPort;
      const upstream = net.connect(Number(port), host, () => {
        client.write('HTTP/1.1 200 Connection established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      sockets.push(client, upstream);
      upstream.on('error', () => client.destroy());
    });
    const proxyPort = await listen(proxy);

    try {
      let resolved = '';
      const agent = getSystemProxyAgent('https://model.example/test?key=ignore', false, async (url) => {
        resolved = url;
        return 'PROXY 127.0.0.1:' + proxyPort;
      });
      const body = await new Promise<string>((resolve, reject) => {
        https
          .get({ host: 'model.example', path: '/test', agent, ca: fs.readFileSync(certPath) }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            response.on('error', reject);
          })
          .on('error', reject);
      });
      expect(body).toBe('proxied-ok');
      expect(connects).toBe(1);
      expect(resolved).toBe('https://model.example/test');
    } finally {
      for (const socket of sockets) socket.destroy();
      await Promise.all([close(target), close(proxy)]);
    }
  });
});

function load(resolution: string | typeof getSystemProxyAgent, port = 80) {
  const url = 'http://model.example:' + port + '/models';
  return new Promise<string>((resolve, reject) => {
    http
      .get(
        url,
        {
          agent:
            typeof resolution === 'string' ? getSystemProxyAgent(url, false, async () => resolution) : resolution(url),
          lookup: (_host, _opts, cb) => cb(null, '127.0.0.1', 4),
          autoSelectFamily: false,
        },
        (res) => {
          let text = '';
          res.on('data', (x) => (text += x));
          res.on('end', () => resolve(text));
          res.on('error', reject);
        },
      )
      .on('error', reject);
  });
}
it('respects DIRECT order and only falls back when allowed', async () => {
  const target = http.createServer((_req, res) => res.end('direct'));
  const port = await listen(target);
  const proxy = http.createServer();
  proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 503 Unavailable\r\n\r\n'));
  const route = 'PROXY 127.0.0.1:' + (await listen(proxy));
  try {
    expect(await load('DIRECT; ' + route, port)).toBe('direct');
    expect(await load(route + '; DIRECT', port)).toBe('direct');
    await expect(load(route, port)).rejects.toThrow('503');
  } finally {
    await Promise.all([close(target), close(proxy)]);
  }
});
it('uses SOCKS5 with remote DNS and fragmented replies', async () => {
  const proxy = net.createServer((socket) => {
    socket.once('data', (greeting) => {
      expect([...greeting]).toEqual([5, 1, 0]);
      socket.write(Buffer.from([5]));
      setTimeout(() => socket.write(Buffer.from([0])), 10);
      socket.once('data', (request) => {
        expect(request.subarray(5, -2).toString()).toBe('model.example');
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
        socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'));
      });
    });
  });
  const port = await listen(proxy);
  try {
    expect(await load('SOCKS5 127.0.0.1:' + port)).toBe('ok');
  } finally {
    await close(proxy);
  }
});
it('bypasses local targets and honors fresh retries', () => {
  expect(getSystemProxyAgent('https://[::1]', false, async () => 'bad')).toBeUndefined();
  expect(getSystemProxyAgent('https://192.168.1.1', true, async () => 'bad')).toBe(false);
});

// Exercise the desktop entry point without a live Electron instance.
it('uses the default Electron session per destination and rechecks after a rule change', async () => {
  const { runInNewContext } = await import('node:vm');
  const { createRequire } = await import('node:module');
  const ts = await import('typescript');
  const runtime = createRequire(path.resolve('package.json'));
  const calls: string[] = [];
  const defaultSession = {
    async resolveProxy(url: string) {
      calls.push(url);
      return calls.length === 1 ? 'DIRECT' : 'PROXY 127.0.0.1:' + proxyPort;
    },
  };
  const source = fs.readFileSync('src/proxy/systemProxy.ts', 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const desktop = {} as typeof import('../proxy/systemProxy');
  runInNewContext(compiled.outputText, {
    exports: desktop,
    process: { versions: { electron: 'test' } },
    URL,
    AbortSignal,
    Buffer,
    require: (name: string) => (name === 'electron' ? { session: { defaultSession } } : runtime(name)),
  });
  const server = http.createServer((_req, res) => res.end('direct'));
  const proxy = http.createServer();
  proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  const proxyPort = await listen(proxy);
  const port = await listen(server);
  const url = 'http://model.example:' + port + '/models';
  try {
    expect(await load(desktop.getSystemProxyAgent, port)).toBe('direct');
    await expect(load(desktop.getSystemProxyAgent, port)).rejects.toThrow('502');
    expect(calls).toEqual([url, url]);
  } finally {
    await Promise.all([close(server), close(proxy)]);
  }
});
