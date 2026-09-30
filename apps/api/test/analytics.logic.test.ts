import { describe, expect, it } from 'vitest';
import {
  aggregateTerms,
  extractTerms,
  gapPriority,
  gapSeverity,
  trendPct,
  type SearchRow,
} from '../src/admin/analytics.logic.js';

const mid = new Date('2026-09-20T00:00:00Z');
const row = (queryNorm: string, over: Partial<SearchRow> = {}): SearchRow => ({
  queryNorm,
  orgId: 'o1',
  weak: true,
  resultCount: 3,
  createdAt: new Date('2026-09-25T00:00:00Z'),
  ...over,
});

describe('gap priority (OMCP-1303)', () => {
  it('grows with demand, breadth and severity', () => {
    const base = { searches: 10, distinctOrgs: 2, severity: 0.6, recent: 5, previous: 5 };
    const p = gapPriority(base);
    expect(gapPriority({ ...base, searches: 100 })).toBeGreaterThan(p);
    expect(gapPriority({ ...base, distinctOrgs: 20 })).toBeGreaterThan(p);
    expect(gapPriority({ ...base, severity: 1 })).toBeGreaterThan(p);
  });

  it('rewards growth up to 2x and never penalises a fall below 1x', () => {
    const base = { searches: 10, distinctOrgs: 1, severity: 1, recent: 5, previous: 5 };
    const flat = gapPriority(base);
    expect(gapPriority({ ...base, recent: 50, previous: 5 })).toBeCloseTo(flat * 2, 1);
    expect(gapPriority({ ...base, recent: 500, previous: 5 })).toBeCloseTo(flat * 2, 1);
    expect(gapPriority({ ...base, recent: 1, previous: 50 })).toBe(flat);
  });

  it('matches the documented formula', () => {
    // log2(1+7) * sqrt(1+3) * 1.0 * trend(1) = 3 * 2 = 6
    expect(gapPriority({ searches: 7, distinctOrgs: 3, severity: 1, recent: 1, previous: 1 })).toBe(
      6,
    );
  });

  it('weighs severity: empty = 1, weak = 0.6', () => {
    expect(gapSeverity(10, 10)).toBe(1);
    expect(gapSeverity(10, 0)).toBeCloseTo(0.6);
    expect(gapSeverity(10, 5)).toBeCloseTo(0.8);
    expect(gapSeverity(0, 0)).toBe(0);
  });
});

describe('trendPct', () => {
  it('is relative growth, null without a baseline', () => {
    expect(trendPct(150, 100)).toBe(50);
    expect(trendPct(50, 100)).toBe(-50);
    expect(trendPct(5, 0)).toBeNull();
    expect(trendPct(0, 0)).toBe(0);
  });
});

describe('extractTerms', () => {
  it('keeps content words and drops placeholders, numbers and stop words', () => {
    const t = extractTerms('price of tesla stock for <email> top 10 in 2024');
    expect(t).toEqual(expect.arrayContaining(['tesla', 'stock']));
    expect(t).not.toContain('email');
    expect(t).not.toContain('10');
    expect(t).not.toContain('2024');
    expect(t).not.toContain('of');
  });
});

describe('aggregateTerms', () => {
  const weakRows = [
    row('tesla stock price', { orgId: 'a', resultCount: 0 }),
    row('aapl stock quote', { orgId: 'b' }),
    row('stock options chain', { orgId: 'a' }),
    row('stock price of microsoft', { orgId: 'c', createdAt: new Date('2026-09-10T00:00:00Z') }),
  ];
  // "price" also appears in many answered searches, so it must not surface as a gap.
  const answered = Array.from({ length: 12 }, () => row('bitcoin price', { weak: false }));

  it('surfaces distinctive terms and drops generic ones', () => {
    const terms = aggregateTerms([...weakRows, ...answered], mid);
    const stock = terms.find((t) => t.term === 'stock');
    expect(stock).toBeDefined();
    expect(stock?.searches).toBe(4);
    expect(stock?.distinctOrgs).toBe(3);
    expect(stock?.empty).toBe(1);
    expect(stock?.recent).toBe(3);
    expect(stock?.previous).toBe(1);
    expect(stock?.samples.length).toBeLessThanOrEqual(3);
    expect(terms.find((t) => t.term === 'price')).toBeUndefined();
    expect(terms[0]?.term).toBe('stock');
  });

  it('never reports a word the catalog already uses', () => {
    const rows = [row('polygon gas price'), row('polygon gas price', { orgId: 'b' })];
    const known = new Set(['gas', 'price']);
    expect(aggregateTerms(rows, mid, { known }).map((t) => t.term)).toEqual(['polygon']);
    expect(aggregateTerms(rows, mid).map((t) => t.term)).toEqual(
      expect.arrayContaining(['polygon', 'gas', 'price']),
    );
  });

  it('needs at least two weak searches and a weak majority', () => {
    expect(aggregateTerms([row('unicorn')], mid)).toEqual([]);
    const mostlyAnswered = [
      row('nft floor'),
      ...Array.from({ length: 5 }, () => row('nft floor', { weak: false })),
    ];
    expect(aggregateTerms(mostlyAnswered, mid)).toEqual([]);
  });

  it('is deterministic: ties break alphabetically', () => {
    const rows = [row('alpha beta'), row('alpha beta')];
    expect(aggregateTerms(rows, mid).map((t) => t.term)).toEqual(['alpha', 'beta']);
  });
});
