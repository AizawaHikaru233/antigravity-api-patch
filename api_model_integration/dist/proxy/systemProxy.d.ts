import * as http from 'node:http';
type Resolver = (url: string) => Promise<string>;
export declare function isDirectHost(host: string): boolean;
export declare function getSystemProxyAgent(target: URL | string, fresh?: boolean, resolver?: Resolver): http.Agent | false | undefined;
export {};
//# sourceMappingURL=systemProxy.d.ts.map