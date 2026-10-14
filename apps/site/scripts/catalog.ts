import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface CatalogStats {
  connectors: number;
  capabilities: number;
  /** Capability count per provider slug (directory name under connectors/). */
  perProvider: Record<string, number>;
}

/** Counts connectors and capabilities from the declarative manifests, so the site never shows stale numbers. */
export function catalogStats(connectorsDir: string): CatalogStats {
  const perProvider: Record<string, number> = {};
  for (const entry of readdirSync(connectorsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let raw: string;
    try {
      raw = readFileSync(join(connectorsDir, entry.name, 'manifest.yaml'), 'utf8');
    } catch {
      continue;
    }
    const manifest = parse(raw) as { capabilities?: unknown[] } | null;
    perProvider[entry.name] = manifest?.capabilities?.length ?? 0;
  }
  const counts = Object.values(perProvider);
  return {
    connectors: counts.length,
    capabilities: counts.reduce((a, b) => a + b, 0),
    perProvider,
  };
}

/**
 * Fills `{{catalog.connectors}}`, `{{catalog.capabilities}}` and `{{catalog.count:<slug>}}` in HTML.
 * An unknown slug or a leftover placeholder fails the build instead of shipping a broken page.
 */
export function fillCatalog(html: string, stats: CatalogStats): string {
  const out = html
    .replaceAll('{{catalog.connectors}}', String(stats.connectors))
    .replaceAll('{{catalog.capabilities}}', String(stats.capabilities))
    .replace(/\{\{catalog\.count:([a-z0-9_]+)\}\}/g, (_, slug: string) => {
      const n = stats.perProvider[slug];
      if (n === undefined) throw new Error(`site: unknown connector slug "${slug}"`);
      return String(n);
    });
  const left = /\{\{catalog\.[^}]*\}\}/.exec(out);
  if (left) throw new Error(`site: unresolved placeholder ${left[0]}`);
  return out;
}
