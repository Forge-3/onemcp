import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Embedder } from '../embeddings/embedder.js';
import { manifestSearchDocs } from '../manifest/docs.js';
import { loadManifestDir } from '../manifest/load.js';
import {
  isWeakMatch,
  SearchIndex,
  type SearchDiagnostics,
  type SearchDoc,
  type WeakThresholds,
} from '../search/index.js';

export interface EvalCase {
  query: string;
  expected: string[];
  lang?: string;
}

export interface EvalReport {
  cases: number;
  recallAt1: number;
  recallAt5: number;
  misses: Array<{ query: string; expected: string[]; got: string[] }>;
  p95Ms: number;
}

export async function loadCatalogDocs(connectorsDir: string): Promise<SearchDoc[]> {
  const docs: SearchDoc[] = [];
  for (const entry of (await readdir(connectorsDir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const r = await loadManifestDir(join(connectorsDir, entry.name));
    if (!r.ok)
      throw new Error(
        `${entry.name}: ${r.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      );
    docs.push(...manifestSearchDocs(r.manifest));
  }
  return docs;
}

export async function runSearchEval(
  connectorsDir: string,
  evalFile: string,
  embedder: Embedder,
): Promise<EvalReport> {
  const docs = await loadCatalogDocs(connectorsDir);
  const index = await new SearchIndex(embedder).build(docs);
  const cases: EvalCase[] = (await readFile(evalFile, 'utf8'))
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('//'))
    .map((l) => JSON.parse(l) as EvalCase);
  let hit1 = 0;
  let hit5 = 0;
  const times: number[] = [];
  const misses: EvalReport['misses'] = [];
  for (const c of cases) {
    const t0 = performance.now();
    const hits = await index.query(c.query, { limit: 5 });
    times.push(performance.now() - t0);
    const ids = hits.map((h) => h.doc.id);
    if (c.expected.includes(ids[0] ?? '')) hit1++;
    if (ids.some((id) => c.expected.includes(id))) hit5++;
    else misses.push({ query: c.query, expected: c.expected, got: ids });
  }
  times.sort((a, b) => a - b);
  return {
    cases: cases.length,
    recallAt1: hit1 / cases.length,
    recallAt5: hit5 / cases.length,
    misses,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
  };
}

export interface Summary {
  min: number;
  p10: number;
  p50: number;
  p90: number;
  max: number;
}

export interface CalibrationReport {
  embedder: string;
  positives: number;
  gaps: number;
  cosine: { positives: Summary; gaps: Summary };
  bm25: { positives: Summary; gaps: Summary };
  suggested: WeakThresholds;
  /** Share of gap queries flagged weak with the suggested thresholds. */
  gapRecall: number;
  /** Share of well-answered queries wrongly flagged weak. */
  falsePositiveRate: number;
}

function summarize(v: number[]): Summary {
  const s = [...v].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { min: s[0] ?? 0, p10: at(0.1), p50: at(0.5), p90: at(0.9), max: s[s.length - 1] ?? 0 };
}

/**
 * Compare the relevance signals of queries the catalog answers (from the eval set, top-1 correct) with
 * queries it cannot (`search-gaps.jsonl`), and suggest weak-match thresholds: maximise the share of gaps
 * flagged while keeping false alarms on answered queries at or below `maxFalsePositive`.
 */
export async function runCalibration(
  connectorsDir: string,
  evalFile: string,
  gapsFile: string,
  embedder: Embedder,
  maxFalsePositive = 0.05,
): Promise<CalibrationReport> {
  const docs = await loadCatalogDocs(connectorsDir);
  const index = await new SearchIndex(embedder).build(docs);
  const read = async <T>(f: string) =>
    (await readFile(f, 'utf8'))
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('//'))
      .map((l) => JSON.parse(l) as T);

  const positives: SearchDiagnostics[] = [];
  for (const c of await read<EvalCase>(evalFile)) {
    const { hits, diag } = await index.queryDetailed(c.query, { limit: 5 });
    if (c.expected.includes(hits[0]?.doc.id ?? '')) positives.push(diag);
  }
  const gaps: SearchDiagnostics[] = [];
  for (const c of await read<{ query: string }>(gapsFile)) {
    gaps.push((await index.queryDetailed(c.query, { limit: 5 })).diag);
  }

  const cosines = [...new Set([...positives, ...gaps].map((d) => d.topCosine))].sort(
    (a, b) => a - b,
  );
  const bm25s = [0, ...new Set([...positives, ...gaps].map((d) => d.topBm25))].sort(
    (a, b) => a - b,
  );
  const rate = (set: SearchDiagnostics[], t: WeakThresholds) =>
    set.length ? set.filter((d) => isWeakMatch(d, t)).length / set.length : 0;
  let best = { t: { cosine: 0, bm25: 0 }, gapRecall: -1, fpr: 0 };
  // Candidate cut-offs sit just above an observed value, so "< threshold" flags that value.
  for (const c of cosines.map((v) => v + 1e-9)) {
    for (const b of bm25s.map((v) => v + 1e-9)) {
      const t = { cosine: c, bm25: b };
      const fpr = rate(positives, t);
      if (fpr > maxFalsePositive) continue;
      const gr = rate(gaps, t);
      if (gr > best.gapRecall) best = { t, gapRecall: gr, fpr };
    }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    embedder: embedder.model,
    positives: positives.length,
    gaps: gaps.length,
    cosine: {
      positives: summarize(positives.map((d) => d.topCosine)),
      gaps: summarize(gaps.map((d) => d.topCosine)),
    },
    bm25: {
      positives: summarize(positives.map((d) => d.topBm25)),
      gaps: summarize(gaps.map((d) => d.topBm25)),
    },
    suggested: { cosine: round(best.t.cosine), bm25: round(best.t.bm25) },
    gapRecall: Math.max(best.gapRecall, 0),
    falsePositiveRate: best.fpr,
  };
}
