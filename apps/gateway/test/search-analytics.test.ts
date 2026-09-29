import { describe, expect, it } from 'vitest';
import type { SearchDiagnostics } from '@onemcp/connector-sdk';
import {
  buildSearchEvent,
  queryHashOf,
  searchOutcome,
  type SearchEventInput,
} from '../src/mcp/search-analytics.js';

const strong: SearchDiagnostics = { lexicalHits: 4, topBm25: 20, topCosine: 0.9, exactId: false };
const noise: SearchDiagnostics = { lexicalHits: 0, topBm25: 0, topCosine: 0.1, exactId: false };

function input(over: Partial<SearchEventInput> = {}): SearchEventInput {
  return {
    orgId: 'org_1',
    keyId: 'key_1',
    query: 'price of ETH in USD',
    textAnalytics: true,
    resultCount: 5,
    results: ['a.b.c', 'd.e.f', 'g.h.i', 'j.k.l', 'm.n.o'],
    topId: 'coingecko.price.simple',
    diag: strong,
    filtered: false,
    latencyMs: 3,
    model: 'onemcp/hash-384-v1',
    now: new Date('2026-09-30T10:00:00Z'),
    ...over,
  };
}

describe('buildSearchEvent (OMCP-1302)', () => {
  it('stores only the scrubbed text', () => {
    const e = buildSearchEvent(
      input({ query: 'balance of 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe for jan@example.com' }),
    );
    expect(e.queryNorm).toBe('balance of <addr> for <email>');
    expect(JSON.stringify(e)).not.toMatch(/0xde0B|jan@example/i);
  });

  it('drops text and hash when the org opted out', () => {
    const e = buildSearchEvent(input({ textAnalytics: false }));
    expect(e.queryNorm).toBeNull();
    expect(e.queryHash).toBeNull();
    // Counters and signals still flow.
    expect(e.resultCount).toBe(5);
    expect(e.topBm25).toBe(20);
    expect(JSON.stringify(e)).not.toContain('ETH');
  });

  it('flags weak matches with the model thresholds and empty results always', () => {
    expect(buildSearchEvent(input()).weak).toBe(false);
    expect(buildSearchEvent(input({ diag: noise })).weak).toBe(true);
    expect(buildSearchEvent(input({ resultCount: 0, topId: null })).weak).toBe(true);
  });

  it('never calls an unknown model weak on signals alone', () => {
    expect(buildSearchEvent(input({ diag: noise, model: 'other/model' })).weak).toBe(false);
  });

  it('keeps the filtered flag and a stable shape', () => {
    const e = buildSearchEvent(input({ filtered: true }));
    expect(e).toMatchObject({
      type: 'search',
      orgId: 'org_1',
      keyId: 'key_1',
      filtered: true,
      at: '2026-09-30T10:00:00.000Z',
    });
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('queryHashOf', () => {
  it('ignores word order, case and simple inflection', () => {
    expect(queryHashOf('gas price eth')).toBe(queryHashOf('ETH gas prices'));
  });

  it('separates different needs and never collides on placeholders alone', () => {
    expect(queryHashOf('gas price eth')).not.toBe(queryHashOf('tesla stock price'));
    expect(queryHashOf('<addr>')).not.toBe(queryHashOf('<email>'));
  });
});

describe('searchOutcome', () => {
  it('classifies hit, weak and empty', () => {
    expect(searchOutcome({ resultCount: 3, weak: false })).toBe('hit');
    expect(searchOutcome({ resultCount: 3, weak: true })).toBe('weak');
    expect(searchOutcome({ resultCount: 0, weak: true })).toBe('empty');
  });
});
