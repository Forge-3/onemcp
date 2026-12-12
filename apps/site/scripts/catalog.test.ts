import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogStats, fillCatalog } from './catalog';

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'site-catalog-'));
  const add = (slug: string, caps: number) => {
    mkdirSync(join(dir, slug));
    const list = Array.from({ length: caps }, (_, i) => `  - id: ${slug}.x.c${i}`).join('\n');
    writeFileSync(join(dir, slug, 'manifest.yaml'), `capabilities:\n${list}\n`);
  };
  add('nbp', 5);
  add('krs', 2);
  mkdirSync(join(dir, 'no_manifest'));
  writeFileSync(join(dir, 'README.md'), '# not a connector');
  return dir;
}

describe('catalog stats', () => {
  it('counts connectors and capabilities from manifests', () => {
    expect(catalogStats(fixture())).toEqual({
      connectors: 2,
      capabilities: 7,
      perProvider: { nbp: 5, krs: 2 },
    });
  });

  it('fills placeholders', () => {
    const s = catalogStats(fixture());
    expect(
      fillCatalog('{{catalog.connectors}}/{{catalog.capabilities}}/{{catalog.count:nbp}}', s),
    ).toBe('2/7/5');
  });

  it('fails on an unknown slug or a typo in a placeholder', () => {
    const s = catalogStats(fixture());
    expect(() => fillCatalog('{{catalog.count:nope}}', s)).toThrow('unknown connector slug');
    expect(() => fillCatalog('{{catalog.conectors}}', s)).toThrow('unresolved placeholder');
  });

  it('matches the real connectors directory', () => {
    const s = catalogStats(join(import.meta.dirname, '../../../connectors'));
    expect(s.connectors).toBeGreaterThan(0);
    expect(s.capabilities).toBeGreaterThanOrEqual(s.connectors);
  });
});
