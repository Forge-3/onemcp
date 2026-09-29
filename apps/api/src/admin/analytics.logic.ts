import { analyze } from '@onemcp/connector-sdk';

/** How much a missed search says about a gap: no result at all vs. a result that is probably unrelated. */
export const GAP_SEVERITY = { empty: 1, weak: 0.6 } as const;

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Relative growth of the second half of the window over the first; null when there is no baseline. */
export function trendPct(recent: number, previous: number): number | null {
  if (previous <= 0) return recent > 0 ? null : 0;
  return Math.round(((recent - previous) / previous) * 1000) / 10;
}

/**
 * Priority of a catalog gap (docs/analytics.md): demand (log of searches), breadth (distinct orgs),
 * severity and growth. `trend` is 1 for a flat or falling gap and at most 2 for a doubling one.
 */
export function gapPriority(g: {
  searches: number;
  distinctOrgs: number;
  severity: number;
  recent: number;
  previous: number;
}): number {
  const growth = (g.recent - g.previous) / Math.max(g.previous, 1);
  const trend = Math.min(2, Math.max(1, 1 + growth));
  return round2(Math.log2(1 + g.searches) * Math.sqrt(1 + g.distinctOrgs) * g.severity * trend);
}

/** (empty·1.0 + weak·0.6) / searches for the searches of one gap. */
export function gapSeverity(searches: number, empty: number): number {
  if (searches <= 0) return 0;
  return (empty * GAP_SEVERITY.empty + (searches - empty) * GAP_SEVERITY.weak) / searches;
}

/** Content words of a scrubbed query: stemmed, without stop words, placeholders, numbers and 1–2 letter noise. */
export function extractTerms(queryNorm: string): string[] {
  const text = queryNorm.replace(/<[a-z]+>/g, ' ');
  return [...new Set(analyze(text))].filter((t) => t.length >= 3 && !/^\d+$/.test(t));
}

export interface SearchRow {
  queryNorm: string;
  orgId: string;
  weak: boolean;
  resultCount: number;
  createdAt: Date;
}

export interface TermGap {
  term: string;
  /** Weak or empty searches containing the term. */
  searches: number;
  distinctOrgs: number;
  /** Weak searches / all searches containing the term. Generic words ("price") stay low. */
  weakShare: number;
  empty: number;
  recent: number;
  previous: number;
  firstSeen: Date;
  lastSeen: Date;
  samples: string[];
  severity: number;
  priority: number;
}

/**
 * Terms that keep showing up in searches the catalog cannot answer ("stock", "nft", "polygon"). Rows are
 * the unfiltered searches of the window (weak or not). A term must be absent from the catalog vocabulary
 * (`known`) and appear mostly in weak searches; that drops generic words such as "price".
 */
export function aggregateTerms(
  rows: SearchRow[],
  midpoint: Date,
  opts: {
    minSearches?: number;
    minWeakShare?: number;
    limit?: number;
    /** Stemmed words the catalog already uses (titles, summaries, tags): never a gap by definition. */
    known?: ReadonlySet<string>;
  } = {},
): TermGap[] {
  const minSearches = opts.minSearches ?? 2;
  const minWeakShare = opts.minWeakShare ?? 0.6;
  interface Acc {
    total: number;
    weak: number;
    empty: number;
    recent: number;
    previous: number;
    orgs: Set<string>;
    first: Date;
    last: Date;
    samples: string[];
  }
  const acc = new Map<string, Acc>();
  for (const r of rows) {
    for (const term of extractTerms(r.queryNorm)) {
      let a = acc.get(term);
      if (!a)
        acc.set(
          term,
          (a = {
            total: 0,
            weak: 0,
            empty: 0,
            recent: 0,
            previous: 0,
            orgs: new Set(),
            first: r.createdAt,
            last: r.createdAt,
            samples: [],
          }),
        );
      a.total++;
      if (!r.weak) continue;
      a.weak++;
      if (r.resultCount === 0) a.empty++;
      if (r.createdAt >= midpoint) a.recent++;
      else a.previous++;
      a.orgs.add(r.orgId);
      if (r.createdAt < a.first) a.first = r.createdAt;
      if (r.createdAt > a.last) a.last = r.createdAt;
      if (a.samples.length < 3 && !a.samples.includes(r.queryNorm)) a.samples.push(r.queryNorm);
    }
  }
  const out: TermGap[] = [];
  for (const [term, a] of acc) {
    if (opts.known?.has(term)) continue;
    const weakShare = a.weak / a.total;
    if (a.weak < minSearches || weakShare < minWeakShare) continue;
    const severity = gapSeverity(a.weak, a.empty);
    out.push({
      term,
      searches: a.weak,
      distinctOrgs: a.orgs.size,
      weakShare: Math.round(weakShare * 100) / 100,
      empty: a.empty,
      recent: a.recent,
      previous: a.previous,
      firstSeen: a.first,
      lastSeen: a.last,
      samples: a.samples,
      severity,
      priority: gapPriority({
        searches: a.weak,
        distinctOrgs: a.orgs.size,
        severity,
        recent: a.recent,
        previous: a.previous,
      }),
    });
  }
  return out
    .sort((x, y) => y.priority - x.priority || x.term.localeCompare(y.term))
    .slice(0, opts.limit ?? 100);
}
