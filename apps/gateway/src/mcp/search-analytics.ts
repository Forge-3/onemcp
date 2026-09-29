import { createHash, randomUUID } from 'node:crypto';
import {
  analyze,
  isWeakMatch,
  WEAK_THRESHOLDS,
  type SearchDiagnostics,
} from '@onemcp/connector-sdk';
import { scrubQuery, type SearchEventMessage } from '@onemcp/shared';

/** Order- and inflection-insensitive fingerprint of a scrubbed query (groups "gas price eth" / "ETH gas prices"). */
export function queryHashOf(scrubbed: string): string {
  const tokens = [...new Set(analyze(scrubbed))].sort();
  // Only placeholders or stop words left: fall back to the text so unrelated queries do not all collide.
  const basis = tokens.length ? tokens.join(' ') : scrubbed;
  return createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

export interface SearchEventInput {
  orgId: string;
  keyId: string | null;
  /** Raw agent query. Never stored: only its scrubbed form, and only when `textAnalytics` is on. */
  query: string;
  /** Org setting `searchTextAnalytics`. Off = no text, no hash. */
  textAnalytics: boolean;
  resultCount: number;
  /** Capability ids returned, in order. */
  results: string[];
  topId: string | null;
  diag: SearchDiagnostics;
  /** Agent filters or org policy narrowed the search: an empty result is not a catalog gap. */
  filtered: boolean;
  latencyMs: number;
  /** `SearchIndex.model`: thresholds are per embedding model. */
  model: string;
  now?: Date;
}

export type SearchOutcome = 'hit' | 'weak' | 'empty';

export function searchOutcome(e: Pick<SearchEventMessage, 'resultCount' | 'weak'>): SearchOutcome {
  return e.resultCount === 0 ? 'empty' : e.weak ? 'weak' : 'hit';
}

/** Build the stream event of one search. Pure: no I/O, so it is cheap to test and safe on the hot path. */
export function buildSearchEvent(i: SearchEventInput): SearchEventMessage {
  const t = WEAK_THRESHOLDS[i.model];
  const weak = i.resultCount === 0 || (t ? isWeakMatch(i.diag, t) : false);
  const queryNorm = i.textAnalytics ? scrubQuery(i.query) : null;
  return {
    type: 'search',
    id: randomUUID(),
    orgId: i.orgId,
    keyId: i.keyId,
    queryNorm,
    queryHash: queryNorm === null ? null : queryHashOf(queryNorm),
    resultCount: i.resultCount,
    // Bounded: the search limit is 50 at most.
    results: i.results.slice(0, 50),
    topId: i.topId,
    topBm25: i.diag.topBm25,
    topCosine: i.diag.topCosine,
    lexicalHits: i.diag.lexicalHits,
    filtered: i.filtered,
    weak,
    latencyMs: i.latencyMs,
    model: i.model,
    at: (i.now ?? new Date()).toISOString(),
  };
}
