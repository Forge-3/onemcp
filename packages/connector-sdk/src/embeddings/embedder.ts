import { analyze } from '../search/text.js';

export const EMBEDDING_DIMS = 384;

export interface Embedder {
  /** Stable model id stored with embeddings; indexes built with a different model are recomputed. */
  readonly model: string;
  readonly dims: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

function fnv1a(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function l2normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

/**
 * Deterministic feature-hashing embedder (word unigrams with bilingual expansion + char trigrams).
 * Zero dependencies, air-gapped, ~0.02 ms per query. Used when the ONNX model is unavailable.
 */
export class HashingEmbedder implements Embedder {
  readonly model = 'onemcp/hash-384-v1';
  readonly dims = EMBEDDING_DIMS;

  embedOne(text: string): Float32Array {
    const v = new Float32Array(this.dims);
    const add = (feature: string, w: number) => {
      const h = fnv1a(feature);
      const idx = h % this.dims;
      v[idx]! += (h & 0x80000000 ? -1 : 1) * w;
    };
    for (const tok of analyze(text, { expand: true })) {
      add(`w:${tok}`, 1);
      const padded = `^${tok}$`;
      for (let i = 0; i + 3 <= padded.length; i++) add(`c:${padded.slice(i, i + 3)}`, 0.35);
    }
    return l2normalize(v);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.embedOne(t));
  }
}

type FeatureExtractor = (
  texts: string[],
  opts: { pooling: 'cls' | 'mean'; normalize: boolean },
) => Promise<{
  tolist(): number[][];
}>;

/**
 * ONNX embedder (`@huggingface/transformers`, default `Xenova/bge-small-en-v1.5`, 384 dims). The model is
 * downloaded once into `cacheDir`. Loaded lazily; the package is an optional dependency.
 */
export class OnnxEmbedder implements Embedder {
  readonly dims = EMBEDDING_DIMS;
  private extractor: FeatureExtractor | null = null;

  constructor(
    readonly model: string,
    private readonly cacheDir: string,
  ) {}

  async init(): Promise<void> {
    if (this.extractor) return;
    const mod = (await import('@huggingface/transformers')) as unknown as {
      env: { cacheDir: string; allowRemoteModels: boolean };
      pipeline: (task: string, model: string, opts: object) => Promise<FeatureExtractor>;
    };
    mod.env.cacheDir = this.cacheDir;
    this.extractor = await mod.pipeline('feature-extraction', this.model, { dtype: 'q8' });
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    await this.init();
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 32) {
      const res = await this.extractor!(texts.slice(i, i + 32), {
        pooling: 'cls',
        normalize: true,
      });
      for (const row of res.tolist()) out.push(Float32Array.from(row));
    }
    return out;
  }
}

export interface EmbedderConfig {
  provider?: 'auto' | 'onnx' | 'hash';
  model?: string;
  cacheDir?: string;
  log?: (msg: string) => void;
}

/** `auto`: try ONNX, fall back to hashing (e.g. offline without a cached model). */
export async function createEmbedder(cfg: EmbedderConfig = {}): Promise<Embedder> {
  const provider = cfg.provider ?? 'auto';
  if (provider === 'hash') return new HashingEmbedder();
  const onnx = new OnnxEmbedder(
    cfg.model ?? 'Xenova/bge-small-en-v1.5',
    cfg.cacheDir ?? './models',
  );
  try {
    await onnx.init();
    return onnx;
  } catch (e) {
    if (provider === 'onnx') throw e;
    cfg.log?.(
      `ONNX embedder unavailable (${(e as Error).message.slice(0, 120)}); using hashing embedder`,
    );
    return new HashingEmbedder();
  }
}
