import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Embedder } from '../embeddings/embedder.js';
import { manifestSearchDocs } from '../manifest/docs.js';
import { loadManifestDir } from '../manifest/load.js';
import { SearchIndex, type SearchDoc } from '../search/index.js';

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
