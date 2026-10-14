/**
 * Cloudflare Worker for onemcp.org: the landing page at / and the web console (apps/web) under /app/.
 * The console part is the Workers counterpart of the nginx image (infra/nginx/web.conf.template +
 * 40-onemcp-config.sh): /app/config.js is rendered from vars and unknown /app/* paths fall back to the
 * SPA shell. Every response gets the same security headers.
 */
import { estimateTokens } from '../scripts/markdown-tokens';
import { CONTENT_SIGNAL } from '../scripts/seo';

export interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  ONEMCP_API_URL?: string;
  ONEMCP_GATEWAY_URL?: string;
  ONEMCP_DEMO?: string;
}

export const APP_BASE = '/app/';

/** Pages with a Markdown twin generated at build time (scripts/markdown.ts). */
const MARKDOWN: Record<string, string> = { '/': '/index.md', '/en/': '/en/index.md' };

/**
 * True when the client ranks text/markdown at least as high as text/html (RFC 9110 q-values). A
 * browser never lists text/markdown, so it keeps getting HTML.
 */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  const q: Record<string, number> = {};
  for (const part of accept.split(',')) {
    const [type = '', ...params] = part.trim().toLowerCase().split(';');
    const qp = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const value = qp ? Number(qp.slice(2)) : 1;
    q[type.trim()] = Number.isFinite(value) ? value : 0;
  }
  const md = q['text/markdown'] ?? 0;
  return md > 0 && md >= (q['text/html'] ?? 0);
}

export function configJs(env: Env): string {
  const demo = env.ONEMCP_DEMO === 'true' || env.ONEMCP_DEMO === '1';
  const cfg = {
    apiUrl: env.ONEMCP_API_URL ?? '',
    gatewayUrl: env.ONEMCP_GATEWAY_URL ?? '',
    demo,
  };
  return `window.__ONEMCP_CONFIG__ = ${JSON.stringify(cfg)};\n`;
}

export function securityHeaders(env: Env): Record<string, string> {
  const connect = ["'self'", env.ONEMCP_API_URL, env.ONEMCP_GATEWAY_URL].filter(Boolean).join(' ');
  return {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ${connect}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  };
}

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  if (url.hostname.startsWith('www.')) {
    url.hostname = url.hostname.slice(4);
    return Response.redirect(url.toString(), 301);
  }
  if (url.pathname === '/en') {
    url.pathname = '/en/';
    return Response.redirect(url.toString(), 301);
  }
  if (url.pathname === '/app') {
    url.pathname = APP_BASE;
    return Response.redirect(url.toString(), 301);
  }
  const mdPath = MARKDOWN[url.pathname];
  if (
    mdPath &&
    (req.method === 'GET' || req.method === 'HEAD') &&
    prefersMarkdown(req.headers.get('Accept'))
  ) {
    const md = await env.ASSETS.fetch(new Request(new URL(mdPath, url), { method: req.method }));
    if (md.ok) {
      const text = await md.text();
      return new Response(req.method === 'HEAD' ? null : text, {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Signal': CONTENT_SIGNAL,
          'x-markdown-tokens': String(estimateTokens(text)),
          Link: `<${new URL(url.pathname, url).toString()}>; rel="canonical"`,
          'Cache-Control': 'public, max-age=0, must-revalidate',
        },
      });
    }
  }
  if (url.pathname === `${APP_BASE}config.js`) {
    return new Response(configJs(env), {
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
  const res = await env.ASSETS.fetch(req);
  // Console routes live in the SPA: any missing page under /app/ gets its shell, not the site 404.
  const isPage = req.method === 'GET' && !url.pathname.startsWith(`${APP_BASE}assets/`);
  if (res.status === 404 && url.pathname.startsWith(APP_BASE) && isPage) {
    return env.ASSETS.fetch(new Request(new URL(APP_BASE, url), req));
  }
  return res;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const res = await route(req, env, url);
    if (res.status >= 300 && res.status < 400) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(securityHeaders(env))) out.headers.set(k, v);
    // The console shell is not content: keep it (and its copies of the landing meta tags) out of search.
    if (url.pathname.startsWith(APP_BASE)) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    // Same URL, two representations: caches must key on Accept, and agents can discover the Markdown.
    const md = MARKDOWN[url.pathname];
    if (md) {
      out.headers.append('Vary', 'Accept');
      if (!out.headers.get('Content-Type')?.startsWith('text/markdown')) {
        out.headers.set('Link', `<${md}>; rel="alternate"; type="text/markdown"`);
      }
    }
    if (url.pathname.endsWith('.md')) {
      out.headers.set('Content-Type', 'text/markdown; charset=utf-8');
      out.headers.set('Content-Signal', CONTENT_SIGNAL);
    }
    if (/^\/(app\/)?assets\//.test(url.pathname)) {
      out.headers.set('Cache-Control', 'public, max-age=2592000, immutable');
    }
    return out;
  },
};
