import type { CatalogStats } from './catalog.ts';

export const ORIGIN = 'https://onemcp.org';

/** Language versions of the landing page: path, hreflang and the source file. */
export const PAGES = [
  { path: '/', lang: 'pl' },
  { path: '/en/', lang: 'en' },
] as const;

/** contentsignals.org preferences, in robots.txt and on Markdown responses. */
export const CONTENT_SIGNAL = 'search=yes, ai-input=yes, ai-train=no';

export function robotsTxt(): string {
  return [
    'User-agent: *',
    // contentsignals.org: index and quote the page in AI answers (the site markets a tool for AI
    // agents, see llms.txt), but do not use it for model training.
    `Content-Signal: ${CONTENT_SIGNAL}`,
    // No Disallow for /app/: the console is kept out of the index by X-Robots-Tag (worker), and a
    // crawler blocked here would never see that header and could still list the bare URLs.
    'Allow: /',
    '',
    `Sitemap: ${ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
}

/** Sitemap with hreflang alternates for every language version (and x-default to Polish). */
export function sitemapXml(lastmod: string): string {
  const alternates = [
    ...PAGES.map(
      (p) => `    <xhtml:link rel="alternate" hreflang="${p.lang}" href="${ORIGIN}${p.path}" />`,
    ),
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${ORIGIN}/" />`,
  ].join('\n');
  const urls = PAGES.map(
    (p) => `  <url>
    <loc>${ORIGIN}${p.path}</loc>
    <lastmod>${lastmod}</lastmod>
${alternates}
  </url>`,
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls}
</urlset>
`;
}

/** Plain-text summary for LLM-based search and coding agents (llmstxt.org format). */
export function llmsTxt(stats: CatalogStats): string {
  return `# onemcp

> onemcp is an MCP gateway: one MCP endpoint that gives an AI agent access to many data sources (APIs, MCP servers, registries and websites) through four meta-tools, with one prepaid balance, per-organization policies and an audit log.

- The agent sees 4 tools instead of hundreds of schemas: onemcp_search (find capabilities, any language), onemcp_describe (full input schema on demand), onemcp_call (call through the gateway with field projection and a token limit), onemcp_balance (balance and spend limits).
- Catalog: ${stats.connectors} connectors, ${stats.capabilities} capabilities, including CoinGecko, Etherscan, Ethereum RPC, DefiLlama, NBP (Polish FX rates), Frankfurter (ECB), KRS (Polish company register), GLEIF (LEI), Open-Meteo and Wikipedia.
- Connectors are declarative manifests, not code. Responses from external sources are wrapped in an untrusted envelope.
- Pricing: pay per call (source cost plus margin), cached results pay only the platform fee, BYOK pays only the platform fee, monthly invoicing for organizations.
- Works with Claude Code, Cursor, Claude Desktop and other MCP clients over HTTP, or over stdio via @onemcp/cli.

## Pages

- [onemcp (English)](${ORIGIN}/en/): product overview, how it works, catalog, security, pricing
- [onemcp (Polski)](${ORIGIN}/): the same page in Polish
- [Console](${ORIGIN}/app/login): sign in, API keys, catalog, usage and billing
`;
}
