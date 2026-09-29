import { cosine, type Embedder } from '../embeddings/embedder.js';
import { analyze, rawTokens } from './text.js';

export interface SearchDoc {
  id: string;
  providerSlug: string;
  providerName: string;
  title: string;
  summary: string;
  description?: string | undefined;
  tags: readonly string[];
  /** Precomputed embedding (must come from the same embedder model). */
  embedding?: Float32Array | undefined;
}

export interface SearchHit<T> {
  doc: T;
  score: number;
}

/**
 * Raw relevance signals of a query. The fused RRF `score` is rank-based (the best document scores ≈ 0.033
 * whether or not it is relevant), so gap analytics (OMCP-1301) needs these absolute values instead.
 */
export interface SearchDiagnostics {
  /** Documents with a lexical (BM25) match, after filters. */
  lexicalHits: number;
  /** Best raw BM25 score among allowed documents (0 when nothing matched). */
  topBm25: number;
  /** Best raw cosine similarity among allowed documents (0 without embeddings). */
  topCosine: number;
  /** The query was exactly a capability id. */
  exactId: boolean;
}

export interface DetailedSearchResult<T> {
  hits: SearchHit<T>[];
  diag: SearchDiagnostics;
}

export interface QueryOptions<T> {
  limit?: number;
  filter?: (doc: T) => boolean;
  /** Multiplier applied to the fused score (e.g. 0.5 for degraded capabilities). */
  boost?: (doc: T) => number;
}

interface Posting {
  doc: number;
  tf: number;
}

const K1 = 1.2;
const B = 0.75;
const RRF_K = 60;
const CANDIDATES = 50;

/** Text used for embeddings of a capability. */
export function docEmbeddingText(d: SearchDoc): string {
  return `${d.title}. ${d.summary} Tags: ${d.tags.join(', ')}. Provider: ${d.providerName}.`;
}

/** Query text for embeddings: original + bilingual expansions (helps English-only models on PL queries). */
export function queryEmbeddingText(q: string): string {
  const expanded = analyze(q, { expand: true });
  return `${q} ${expanded.join(' ')}`.trim();
}

/**
 * In-memory hybrid index: BM25 over weighted fields + cosine over embeddings, fused with RRF.
 * Immutable after `build` — reload by building a new index and swapping the reference.
 */
export class SearchIndex<T extends SearchDoc> {
  private docs: T[] = [];
  private vectors: (Float32Array | null)[] = [];
  private postings = new Map<string, Posting[]>();
  private docLen: number[] = [];
  private avgLen = 1;
  private byId = new Map<string, number>();

  constructor(private readonly embedder: Embedder) {}

  get size(): number {
    return this.docs.length;
  }

  get model(): string {
    return this.embedder.model;
  }

  get(id: string): T | undefined {
    const i = this.byId.get(id);
    return i === undefined ? undefined : this.docs[i];
  }

  all(): readonly T[] {
    return this.docs;
  }

  async build(docs: T[]): Promise<this> {
    this.docs = docs;
    this.byId = new Map(docs.map((d, i) => [d.id, i]));
    this.postings = new Map();
    this.docLen = [];

    docs.forEach((d, i) => {
      const tf = new Map<string, number>();
      const add = (text: string | undefined, w: number, expand = true) => {
        if (!text) return;
        for (const t of analyze(text, { expand })) tf.set(t, (tf.get(t) ?? 0) + w);
      };
      add(d.id.replace(/[._]/g, ' '), 2);
      add(d.title, 2);
      add(d.summary, 1);
      add(d.tags.join(' '), 2);
      add(`${d.providerName} ${d.providerSlug.replace(/_/g, ' ')}`, 1.5);
      add(d.description, 0.4);
      let len = 0;
      for (const [term, f] of tf) {
        len += f;
        let list = this.postings.get(term);
        if (!list) this.postings.set(term, (list = []));
        list.push({ doc: i, tf: f });
      }
      this.docLen[i] = len;
    });
    this.avgLen = this.docLen.reduce((a, b) => a + b, 0) / Math.max(1, docs.length);

    const missing = docs
      .map((d, i) => (d.embedding && d.embedding.length === this.embedder.dims ? -1 : i))
      .filter((i) => i >= 0);
    this.vectors = docs.map((d) => d.embedding ?? null);
    if (missing.length) {
      const vecs = await this.embedder.embed(missing.map((i) => docEmbeddingText(docs[i]!)));
      missing.forEach((docIdx, k) => (this.vectors[docIdx] = vecs[k] ?? null));
    }
    return this;
  }

  private bm25(queryTerms: string[], allowed: (i: number) => boolean): Map<number, number> {
    const scores = new Map<number, number>();
    const N = this.docs.length;
    const seen = new Set<string>();
    for (const term of queryTerms) {
      if (seen.has(term)) continue;
      seen.add(term);
      const list = this.postings.get(term);
      if (!list) continue;
      const idf = Math.log(1 + (N - list.length + 0.5) / (list.length + 0.5));
      for (const { doc, tf } of list) {
        if (!allowed(doc)) continue;
        const norm = (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * this.docLen[doc]!) / this.avgLen));
        scores.set(doc, (scores.get(doc) ?? 0) + idf * norm);
      }
    }
    return scores;
  }

  async query(q: string, opts: QueryOptions<T> = {}): Promise<SearchHit<T>[]> {
    return (await this.queryDetailed(q, opts)).hits;
  }

  /** Same ranking as `query`, plus the raw relevance signals (no extra work: they are computed anyway). */
  async queryDetailed(q: string, opts: QueryOptions<T> = {}): Promise<DetailedSearchResult<T>> {
    const limit = Math.min(Math.max(opts.limit ?? 5, 1), 50);
    const filter = opts.filter;
    const allowedCache = new Map<number, boolean>();
    const allowed = (i: number) => {
      if (!filter) return true;
      let v = allowedCache.get(i);
      if (v === undefined) allowedCache.set(i, (v = filter(this.docs[i]!)));
      return v;
    };

    // Exact capability id in the query → always first.
    const exact = rawTokens(q).length > 0 ? this.byId.get(q.trim()) : undefined;

    const terms = analyze(q, { expand: true });
    const lexical = [...this.bm25(terms, allowed).entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, CANDIDATES);

    const [qv] = await this.embedder.embed([queryEmbeddingText(q)]);
    const semantic: [number, number][] = [];
    if (qv) {
      for (let i = 0; i < this.docs.length; i++) {
        const v = this.vectors[i];
        if (!v || !allowed(i)) continue;
        semantic.push([i, cosine(qv, v)]);
      }
      semantic.sort((a, b) => b[1] - a[1]);
      semantic.length = Math.min(semantic.length, CANDIDATES);
    }

    const fused = new Map<number, number>();
    lexical.forEach(([doc], rank) =>
      fused.set(doc, (fused.get(doc) ?? 0) + 1 / (RRF_K + rank + 1)),
    );
    // Semantic hits below a similarity floor are noise — do not let them in on their own.
    semantic.forEach(([doc, sim], rank) => {
      if (sim < 0.05 && !fused.has(doc)) return;
      fused.set(doc, (fused.get(doc) ?? 0) + 1 / (RRF_K + rank + 1));
    });
    if (exact !== undefined && allowed(exact)) fused.set(exact, 10);

    const hits: SearchHit<T>[] = [];
    for (const [doc, score] of fused) {
      const d = this.docs[doc]!;
      hits.push({ doc: d, score: score * (opts.boost ? opts.boost(d) : 1) });
    }
    hits.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
    return {
      hits: hits.slice(0, limit),
      diag: {
        lexicalHits: lexical.length,
        topBm25: lexical[0]?.[1] ?? 0,
        topCosine: semantic[0]?.[1] ?? 0,
        exactId: exact !== undefined && allowed(exact),
      },
    };
  }
}

/** Absolute relevance floors below which a query counts as (probably) not covered by the catalog. */
export interface WeakThresholds {
  cosine: number;
  bm25: number;
}

/**
 * Thresholds per embedding model (`SearchIndex.model`). Measured with `pnpm search:calibrate` (OMCP-1301);
 * raw signals are stored with every search event, so these can be retuned without re-collecting data.
 */
export const WEAK_THRESHOLDS: Record<string, WeakThresholds> = {
  // In-sample on 70 answered and 21 uncovered queries (2026-09-29): every uncovered query flagged, ~4–5% of
  // answered ones flagged. BM25 does most of the separating; the bge cosine range is narrow (0.54–0.87).
  // Small sample: treat as approximate and re-run `pnpm search:calibrate` after catalog changes.
  'onemcp/hash-384-v1': { cosine: 0.702, bm25: 9.89 },
  'Xenova/bge-small-en-v1.5': { cosine: 0.713, bm25: 9.89 },
};

/** A search is weak when neither signal shows real relevance. An exact capability id is never weak. */
export function isWeakMatch(d: SearchDiagnostics, t: WeakThresholds): boolean {
  if (d.exactId) return false;
  return d.topCosine < t.cosine && d.topBm25 < t.bm25;
}
