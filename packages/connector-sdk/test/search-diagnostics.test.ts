import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HashingEmbedder,
  isWeakMatch,
  SearchIndex,
  WEAK_THRESHOLDS,
  type SearchDiagnostics,
} from '../src/index.js';
import { loadCatalogDocs } from '../src/cli/eval.js';

const connectors = join(import.meta.dirname, '../../../connectors');
const evalDir = join(import.meta.dirname, '../eval');

async function jsonl<T>(file: string): Promise<T[]> {
  return (await readFile(join(evalDir, file), 'utf8'))
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('//'))
    .map((l) => JSON.parse(l) as T);
}

async function catalogIndex() {
  return new SearchIndex(new HashingEmbedder()).build(await loadCatalogDocs(connectors));
}

describe('search diagnostics (OMCP-1301)', () => {
  it('queryDetailed ranks exactly like query', async () => {
    const idx = await catalogIndex();
    for (const q of ['ethereum gas price', 'cena złota', 'nbp.gold.price', 'zzqx wvvk']) {
      const plain = await idx.query(q, { limit: 5 });
      const detailed = await idx.queryDetailed(q, { limit: 5 });
      expect(detailed.hits.map((h) => [h.doc.id, h.score])).toEqual(
        plain.map((h) => [h.doc.id, h.score]),
      );
    }
  });

  it('reports strong signals for an on-topic query and none for gibberish', async () => {
    const idx = await catalogIndex();
    const good = (await idx.queryDetailed('ethereum gas price')).diag;
    expect(good.lexicalHits).toBeGreaterThan(0);
    expect(good.topBm25).toBeGreaterThan(5);
    const bad = (await idx.queryDetailed('zzqx wvvk')).diag;
    expect(bad.lexicalHits).toBe(0);
    expect(bad.topBm25).toBe(0);
  });

  it('flags an exact capability id and never calls it weak', async () => {
    const idx = await catalogIndex();
    const { diag } = await idx.queryDetailed('nbp.gold.price');
    expect(diag.exactId).toBe(true);
    expect(isWeakMatch(diag, { cosine: 2, bm25: 1e9 })).toBe(false);
  });

  it('computes signals over allowed documents only', async () => {
    const idx = await catalogIndex();
    const { hits, diag } = await idx.queryDetailed('ethereum gas price', { filter: () => false });
    expect(hits).toEqual([]);
    expect(diag.lexicalHits).toBe(0);
    expect(diag.topBm25).toBe(0);
    expect(diag.topCosine).toBe(0);
  });

  it('isWeakMatch needs both signals to be low', () => {
    const t = { cosine: 0.5, bm25: 8 };
    const d = (topCosine: number, topBm25: number): SearchDiagnostics => ({
      lexicalHits: 1,
      topBm25,
      topCosine,
      exactId: false,
    });
    expect(isWeakMatch(d(0.2, 2), t)).toBe(true);
    expect(isWeakMatch(d(0.9, 2), t)).toBe(false);
    expect(isWeakMatch(d(0.2, 20), t)).toBe(false);
  });

  it('calibrated thresholds still separate uncovered from answered queries (hash embedder)', async () => {
    const idx = await catalogIndex();
    const t = WEAK_THRESHOLDS[idx.model];
    expect(t, `thresholds for ${idx.model}`).toBeDefined();
    const flagged = async (qs: string[]) => {
      let n = 0;
      for (const q of qs) if (isWeakMatch((await idx.queryDetailed(q)).diag, t!)) n++;
      return n / qs.length;
    };
    const gaps = await jsonl<{ query: string }>('search-gaps.jsonl');
    const answered = await jsonl<{ query: string }>('search-eval.jsonl');
    // Catalog drift (new connectors) can make a former gap answerable: then re-run `pnpm search:calibrate`
    // and move that query from search-gaps.jsonl to search-eval.jsonl.
    expect(await flagged(gaps.map((g) => g.query))).toBeGreaterThanOrEqual(0.9);
    expect(await flagged(answered.map((a) => a.query))).toBeLessThanOrEqual(0.1);
  });
});
