import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { catalogStats, fillCatalog } from './scripts/catalog.ts';
import { pageToMarkdown } from './scripts/markdown.ts';
import { llmsTxt, ORIGIN, PAGES, robotsTxt, sitemapXml } from './scripts/seo.ts';

const connectorsDir = join(import.meta.dirname, '../../connectors');

/** Catalog numbers on the landing page come from connectors/*\/manifest.yaml at build time. */
function catalog(): Plugin {
  return {
    name: 'onemcp-site-catalog',
    transformIndexHtml: (html) => fillCatalog(html, catalogStats(connectorsDir)),
  };
}

/** robots.txt, sitemap.xml and llms.txt, generated so their URLs and numbers never go stale. */
function seoFiles(): Plugin {
  return {
    name: 'onemcp-site-seo',
    apply: 'build',
    generateBundle() {
      const lastmod = new Date().toISOString().slice(0, 10);
      const files = {
        'robots.txt': robotsTxt(),
        'sitemap.xml': sitemapXml(lastmod),
        'llms.txt': llmsTxt(catalogStats(connectorsDir)),
      };
      for (const [fileName, source] of Object.entries(files)) {
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
  };
}

/**
 * Preloads the Latin Geist fonts. They are referenced only from the bundled CSS, so without a hint the
 * browser finds them late and the hero headline (the LCP element) renders twice.
 */
function preloadFonts(): Plugin {
  return {
    name: 'onemcp-site-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) =>
        Object.keys(ctx.bundle ?? {})
          .filter((f) => /geist(-mono)?-latin-wght-normal-.*\.woff2$/.test(f))
          .map((f) => ({
            tag: 'link',
            attrs: {
              rel: 'preload',
              href: `/${f}`,
              as: 'font',
              type: 'font/woff2',
              crossorigin: '',
            },
            injectTo: 'head' as const,
          })),
    },
  };
}

/** Writes `<page>/index.md` next to every built language version, for `Accept: text/markdown`. */
function markdownPages(): Plugin {
  let outDir = 'dist';
  return {
    name: 'onemcp-site-markdown',
    apply: 'build',
    configResolved: (c) => void (outDir = c.build.outDir),
    closeBundle() {
      for (const { path } of PAGES) {
        const dir = join(import.meta.dirname, outDir, path);
        writeFileSync(
          join(dir, 'index.md'),
          pageToMarkdown(readFileSync(join(dir, 'index.html'), 'utf8'), ORIGIN),
        );
      }
    },
  };
}

export default defineConfig({
  // Brand assets (favicon, og.png, manifest icons) are shared with the console.
  publicDir: '../web/public',
  plugins: [catalog(), seoFiles(), preloadFonts(), markdownPages()],
  build: {
    rollupOptions: { input: { main: 'index.html', en: 'en/index.html', notFound: '404.html' } },
  },
  server: { host: true },
});
