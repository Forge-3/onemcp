import type { SafeHttpClient } from './safe-http.js';

/**
 * A `fetch` for third-party clients (e.g. the MCP SDK) that goes through SafeHttpClient: allowlist, SSRF
 * guard with DNS pinning, timeouts and size caps. Long-lived GET SSE streams are refused with 405 (we do
 * not need server-initiated notifications and must not hold sockets open).
 */
export function safeFetch(
  http: SafeHttpClient,
  opts: { allowHosts: readonly string[]; timeoutMs: number; maxBytes: number },
): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? {}).forEach((v, k) => (headers[k] = v));
    if (method === 'GET' && /text\/event-stream/.test(headers.accept ?? '')) {
      return new Response(null, {
        status: 405,
        statusText: 'SSE stream not supported by onemcp egress',
      });
    }
    let body: string | undefined;
    if (typeof init.body === 'string') body = init.body;
    else if (init.body instanceof Uint8Array) body = Buffer.from(init.body).toString('utf8');
    else if (init.body != null) throw new Error('safeFetch: unsupported body type');
    const res = await http.request({
      method,
      url: new URL(url),
      headers,
      body,
      allowHosts: opts.allowHosts,
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes,
    });
    const resHeaders = new Headers();
    for (const [k, v] of Object.entries(res.headers)) resHeaders.set(k, v);
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304;
    return new Response(nullBody ? null : new Uint8Array(res.body), {
      status: res.status,
      headers: resHeaders,
    });
  };
}
