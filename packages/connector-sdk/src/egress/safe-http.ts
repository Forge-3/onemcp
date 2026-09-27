import dns from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, ProxyAgent, type Dispatcher } from 'undici';
import { isBlockedAddress } from './ip.js';

export type EgressErrorCode =
  | 'SSRF_BLOCKED'
  | 'HOST_NOT_ALLOWED'
  | 'SCHEME_NOT_ALLOWED'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'NETWORK'
  | 'REDIRECT';

export class EgressError extends Error {
  constructor(
    readonly code: EgressErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EgressError';
  }
}

export interface SafeRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body?: string | undefined;
  allowHosts: readonly string[];
  timeoutMs: number;
  maxBytes: number;
  maxRedirects?: number;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  url: URL;
  elapsedMs: number;
}

export interface SafeHttpOptions {
  allowHttp?: boolean;
  /** `host:port` pairs that may resolve to private addresses (local mocks, never in production). */
  allowPrivate?: readonly string[];
  proxyUrl?: string | undefined;
  userAgent?: string;
  /** Injectable resolver (tests: DNS rebinding simulation). */
  resolver?: (host: string) => Promise<{ address: string; family: number }[]>;
}

const defaultResolver = (host: string) => dns.promises.lookup(host, { all: true, verbatim: true });

/**
 * The ONLY way out to upstreams (AGENTS.md §2). Guarantees:
 * - host must be on the connector allowlist (also for every redirect hop),
 * - every resolved address is checked (private, loopback, link-local/metadata, CGNAT… blocked) and the
 *   connection is pinned to the checked address (no DNS rebinding between check and connect),
 * - https only (http only in dev), timeouts, response size cap, keep-alive pools per origin.
 */
export class SafeHttpClient {
  private readonly guarded: Dispatcher;
  private readonly unguarded: Dispatcher;
  private readonly allowPrivate: Set<string>;
  private readonly resolver: NonNullable<SafeHttpOptions['resolver']>;

  constructor(private readonly opts: SafeHttpOptions = {}) {
    this.allowPrivate = new Set(opts.allowPrivate ?? []);
    this.resolver = opts.resolver ?? defaultResolver;
    const lookup: LookupFunction = (hostname, options, cb) => {
      this.resolveChecked(hostname).then(
        (addrs) => {
          if ((options as { all?: boolean }).all) cb(null, addrs);
          else cb(null, addrs[0]!.address, addrs[0]!.family);
        },
        (e: Error) => cb(e as NodeJS.ErrnoException, '', 0),
      );
    };
    const agentOpts = {
      keepAliveTimeout: 10_000,
      keepAliveMaxTimeout: 60_000,
      connections: 64,
      connect: { lookup, timeout: 5_000 },
    };
    this.guarded = opts.proxyUrl ? new ProxyAgent({ uri: opts.proxyUrl }) : new Agent(agentOpts);
    this.unguarded = new Agent({ keepAliveTimeout: 10_000, connections: 16 });
  }

  /** Resolve and verify all addresses; any blocked address blocks the host (anti-rebinding). */
  async resolveChecked(hostname: string): Promise<{ address: string; family: number }[]> {
    const literal = isIP(hostname.replace(/^\[|\]$/g, ''));
    const addrs = literal
      ? [{ address: hostname.replace(/^\[|\]$/g, ''), family: literal }]
      : await this.resolver(hostname);
    if (addrs.length === 0) throw new EgressError('NETWORK', `Could not resolve ${hostname}`);
    for (const a of addrs) {
      if (isBlockedAddress(a.address))
        throw new EgressError('SSRF_BLOCKED', `Blocked address for ${hostname}`);
    }
    return addrs;
  }

  private checkUrl(url: URL, allowHosts: readonly string[]): { privateOk: boolean } {
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && this.opts.allowHttp)) {
      throw new EgressError('SCHEME_NOT_ALLOWED', `Scheme ${url.protocol} not allowed`);
    }
    if (url.username || url.password)
      throw new EgressError('HOST_NOT_ALLOWED', 'Credentials in URL are not allowed');
    const host = url.hostname.toLowerCase();
    if (!allowHosts.map((h) => h.toLowerCase()).includes(host)) {
      throw new EgressError('HOST_NOT_ALLOWED', `Host ${host} is not allowlisted`);
    }
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return { privateOk: this.allowPrivate.has(`${host}:${port}`) };
  }

  async request(req: SafeRequest): Promise<SafeResponse> {
    const started = performance.now();
    const deadline = AbortSignal.timeout(req.timeoutMs);
    let url = req.url;
    let method = req.method;
    let body = req.body;
    const maxRedirects = req.maxRedirects ?? 3;

    for (let hop = 0; ; hop++) {
      const { privateOk } = this.checkUrl(url, req.allowHosts);
      if (!privateOk) {
        // Literal IPs never go through lookup — check them here. Hostnames are checked in `lookup`.
        if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) await this.resolveChecked(url.hostname);
        // With a proxy the proxy resolves DNS; pre-check (no pinning possible).
        if (this.opts.proxyUrl) await this.resolveChecked(url.hostname);
      }
      let res: Dispatcher.ResponseData;
      try {
        res = await (privateOk ? this.unguarded : this.guarded).request({
          origin: url.origin,
          path: `${url.pathname}${url.search}`,
          method: method as Dispatcher.HttpMethod,
          headers: {
            'user-agent': this.opts.userAgent ?? 'onemcp-gateway/0.1 (+https://onemcp.dev)',
            ...req.headers,
          },
          body: body ?? null,
          signal: deadline,
          headersTimeout: req.timeoutMs,
          bodyTimeout: req.timeoutMs,
        });
      } catch (e) {
        throw this.mapError(e, deadline);
      }

      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        await res.body.dump().catch(() => undefined);
        if (hop >= maxRedirects) throw new EgressError('REDIRECT', 'Too many redirects');
        const loc = Array.isArray(res.headers.location)
          ? res.headers.location[0]!
          : res.headers.location;
        url = new URL(loc, url);
        if (
          res.statusCode === 303 ||
          ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST')
        ) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      const len = Number(res.headers['content-length'] ?? 0);
      if (len > req.maxBytes) {
        res.body.destroy();
        throw new EgressError('TOO_LARGE', 'Upstream response too large');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of res.body) {
          size += (chunk as Buffer).length;
          if (size > req.maxBytes) {
            res.body.destroy();
            throw new EgressError('TOO_LARGE', 'Upstream response too large');
          }
          chunks.push(chunk as Buffer);
        }
      } catch (e) {
        throw this.mapError(e, deadline);
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers))
        if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
      return {
        status: res.statusCode,
        headers,
        body: Buffer.concat(chunks),
        url,
        elapsedMs: performance.now() - started,
      };
    }
  }

  private mapError(e: unknown, deadline: AbortSignal): EgressError {
    if (e instanceof EgressError) return e;
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof EgressError) return cause;
    const code = (e as { code?: string }).code ?? '';
    if (
      deadline.aborted ||
      code === 'UND_ERR_HEADERS_TIMEOUT' ||
      code === 'UND_ERR_BODY_TIMEOUT' ||
      code === 'UND_ERR_CONNECT_TIMEOUT' ||
      (e as Error).name === 'TimeoutError'
    ) {
      return new EgressError('TIMEOUT', 'Upstream timeout');
    }
    const msg = (e as Error).message ?? '';
    if (/Blocked address/.test(msg)) return new EgressError('SSRF_BLOCKED', msg);
    return new EgressError('NETWORK', `Upstream network error (${code || 'unknown'})`);
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.guarded.close(), this.unguarded.close()]);
  }
}
