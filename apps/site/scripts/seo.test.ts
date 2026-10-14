import { describe, expect, it } from 'vitest';
import { llmsTxt, robotsTxt, sitemapXml } from './seo';

describe('seo files', () => {
  it('robots.txt allows crawling (the console uses noindex instead) and points at the sitemap', () => {
    const txt = robotsTxt();
    expect(txt).not.toContain('Disallow');
    expect(txt).toMatch(/^User-agent: \*\nContent-Signal: search=yes, ai-input=yes, ai-train=no$/m);
    expect(txt).toContain('Sitemap: https://onemcp.org/sitemap.xml');
  });

  it('sitemap lists both languages with hreflang alternates', () => {
    const xml = sitemapXml('2026-10-15');
    expect(xml.match(/<url>/g)).toHaveLength(2);
    expect(xml).toContain('<loc>https://onemcp.org/en/</loc>');
    expect(xml).toContain('hreflang="x-default" href="https://onemcp.org/"');
    expect(xml).toContain('<lastmod>2026-10-15</lastmod>');
  });

  it('llms.txt carries the live catalog numbers', () => {
    const txt = llmsTxt({ connectors: 3, capabilities: 9, perProvider: {} });
    expect(txt).toMatch(/^# onemcp\n\n> /);
    expect(txt).toContain('3 connectors, 9 capabilities');
  });
});
