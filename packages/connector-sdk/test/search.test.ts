import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyze, HashingEmbedder, SearchIndex } from '../src/index.js';
import { loadCatalogDocs, runSearchEval } from '../src/cli/eval.js';

const connectors = join(import.meta.dirname, '../../../connectors');

describe('search (OMCP-108/202)', () => {
  it('analyzes Polish queries into English terms', () => {
    expect(analyze('Jaka jest cena złota?', { expand: true })).toEqual(
      expect.arrayContaining(['price', 'gold']),
    );
    expect(analyze('ostatni blok', { expand: true })).toEqual(
      expect.arrayContaining(['latest', 'block']),
    );
  });

  it('meets recall@5 ≥ 0.9 on the eval set (hashing embedder)', async () => {
    const r = await runSearchEval(
      connectors,
      join(import.meta.dirname, '../eval/search-eval.jsonl'),
      new HashingEmbedder(),
    );
    expect(r.cases).toBeGreaterThanOrEqual(50);
    expect(r.recallAt5).toBeGreaterThanOrEqual(0.9);
  });

  it('filters and boosts', async () => {
    const idx = await new SearchIndex(new HashingEmbedder()).build(
      await loadCatalogDocs(connectors),
    );
    const hits = await idx.query('ethereum gas price', {
      filter: (d) => d.providerSlug !== 'etherscan',
    });
    expect(hits.every((h) => h.doc.providerSlug !== 'etherscan')).toBe(true);
    const demoted = await idx.query('ethereum gas price', {
      boost: (d) => (d.id === 'ethereum_rpc.gas.price' ? 0.01 : 1),
    });
    expect(demoted[0]?.doc.id).not.toBe('ethereum_rpc.gas.price');
    const exact = await idx.query('nbp.gold.price');
    expect(exact[0]?.doc.id).toBe('nbp.gold.price');
  });
});
