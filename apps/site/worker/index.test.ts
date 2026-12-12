import { describe, expect, it } from 'vitest';
import worker, { prefersMarkdown, type Env } from './index';

/** In-memory stand-in for the ASSETS binding: known paths return 200, the rest 404. */
function env(files: Record<string, string>, vars: Partial<Env> = {}): Env {
  return {
    ASSETS: {
      fetch: async (req: Request) => {
        const path = new URL(req.url).pathname;
        const body = files[path];
        return body === undefined
          ? new Response('site 404', { status: 404 })
          : new Response(body, { headers: { 'Content-Type': 'text/html' } });
      },
    },
    ...vars,
  };
}

const files = {
  '/': 'landing',
  '/index.md': '# landing',
  '/en/': 'landing en',
  '/en/index.md': '# landing en',
  '/app/': 'console shell',
  '/app/assets/x.js': 'js',
};
const get = (
  path: string,
  e = env(files),
  host = 'https://onemcp.org',
  headers: Record<string, string> = {},
) => worker.fetch(new Request(host + path, { headers }), e);

describe('site worker', () => {
  it('serves the landing page with security headers', async () => {
    const res = await get('/');
    expect(await res.text()).toBe('landing');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  });

  it('redirects www to the apex, keeping the path', async () => {
    const res = await get('/app/login?x=1', env(files), 'https://www.onemcp.org');
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://onemcp.org/app/login?x=1');
  });

  it('redirects /app to /app/', async () => {
    const res = await get('/app');
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://onemcp.org/app/');
  });

  it('redirects /en to /en/ permanently', async () => {
    const res = await get('/en');
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://onemcp.org/en/');
  });

  it('marks the console noindex and leaves the landing page indexable', async () => {
    expect((await get('/app/billing')).headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect((await get('/')).headers.get('X-Robots-Tag')).toBeNull();
  });

  it('serves the console shell for client-side routes', async () => {
    const res = await get('/app/billing');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('console shell');
  });

  it('keeps 404 for missing console assets and site pages', async () => {
    expect((await get('/app/assets/missing.js')).status).toBe(404);
    expect((await get('/nope')).status).toBe(404);
  });

  it('renders /app/config.js from vars as JSON, uncached', async () => {
    const res = await get(
      '/app/config.js',
      env(files, { ONEMCP_API_URL: 'https://api.example', ONEMCP_DEMO: '1' }),
    );
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe(
      'window.__ONEMCP_CONFIG__ = {"apiUrl":"https://api.example","gatewayUrl":"","demo":true};\n',
    );
  });

  it('escapes hostile values instead of breaking out of the script', async () => {
    const res = await get('/app/config.js', env(files, { ONEMCP_API_URL: '";alert(1);"' }));
    expect(await res.text()).toContain('"apiUrl":"\\";alert(1);\\""');
  });

  it('allows API and gateway origins in connect-src only when set', async () => {
    const csp = (
      await get('/', env(files, { ONEMCP_GATEWAY_URL: 'https://mcp.example' }))
    ).headers.get('Content-Security-Policy');
    expect(csp).toContain("connect-src 'self' https://mcp.example;");
  });

  it('caches hashed assets for a long time', async () => {
    const res = await get('/app/assets/x.js');
    expect(res.headers.get('Cache-Control')).toContain('immutable');
  });

  it('serves Markdown to agents that ask for it, HTML to everyone else', async () => {
    const md = await get('/en/', env(files), undefined, { Accept: 'text/markdown' });
    expect(md.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(await md.text()).toBe('# landing en');
    expect(md.headers.get('Vary')).toContain('Accept');
    expect(md.headers.get('x-markdown-tokens')).toBe('3'); // 12 chars / 4
    expect(md.headers.get('Content-Signal')).toContain('ai-train=no');

    const html = await get('/', env(files), undefined, {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    });
    expect(await html.text()).toBe('landing');
    expect(html.headers.get('Vary')).toContain('Accept');
    expect(html.headers.get('Link')).toBe('</index.md>; rel="alternate"; type="text/markdown"');
  });

  it('keeps Markdown off pages that have no Markdown twin', async () => {
    const res = await get('/app/billing', env(files), undefined, { Accept: 'text/markdown' });
    expect(await res.text()).toBe('console shell');
  });

  it('serves the .md files with a Markdown content type', async () => {
    const res = await get('/index.md');
    expect(res.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
  });
});

describe('prefersMarkdown', () => {
  it.each([
    ['text/markdown', true],
    ['text/markdown, text/html;q=0.9', true],
    ['text/html, text/markdown;q=0.5', false],
    ['text/markdown;q=0', false],
    ['*/*', false],
    ['text/html,application/xhtml+xml,*/*;q=0.8', false],
    [null, false],
  ])('%s → %s', (accept, expected) => {
    expect(prefersMarkdown(accept)).toBe(expected);
  });
});
