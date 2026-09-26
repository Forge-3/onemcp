/**
 * JSONPath-lite: `$`, `$.a.b`, `a.b`, `a[0]`, `a[*].b`, `$['odd key']`. No filters, no scripts.
 */
export type PathSegment =
  { kind: 'key'; key: string } | { kind: 'index'; index: number } | { kind: 'wildcard' };

const cache = new Map<string, PathSegment[]>();

export function parsePath(path: string): PathSegment[] {
  const cached = cache.get(path);
  if (cached) return cached;
  let p = path.trim();
  if (p.startsWith('$')) p = p.slice(1);
  const segs: PathSegment[] = [];
  let i = 0;
  while (i < p.length) {
    const ch = p[i];
    if (ch === '.') {
      i++;
      continue;
    }
    if (ch === '[') {
      const end = p.indexOf(']', i);
      if (end < 0) throw new Error(`Invalid path "${path}"`);
      const inner = p.slice(i + 1, end).trim();
      if (inner === '*') segs.push({ kind: 'wildcard' });
      else if (/^\d+$/.test(inner)) segs.push({ kind: 'index', index: Number(inner) });
      else if (/^'.*'$|^".*"$/.test(inner)) segs.push({ kind: 'key', key: inner.slice(1, -1) });
      else throw new Error(`Invalid path segment "[${inner}]" in "${path}"`);
      i = end + 1;
      continue;
    }
    let j = i;
    while (j < p.length && p[j] !== '.' && p[j] !== '[') j++;
    const key = p.slice(i, j);
    if (key === '*') segs.push({ kind: 'wildcard' });
    else if (key.length) segs.push({ kind: 'key', key });
    i = j;
  }
  if (segs.length > 32) throw new Error('Path too deep');
  if (cache.size > 2000) cache.clear();
  cache.set(path, segs);
  return segs;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Select a value. Wildcards map over arrays (or object values) and return arrays. */
export function selectPath(data: unknown, path: string): unknown {
  return selectSegs(data, parsePath(path));
}

function selectSegs(data: unknown, segs: PathSegment[]): unknown {
  if (segs.length === 0) return data;
  const [s, ...rest] = segs as [PathSegment, ...PathSegment[]];
  if (s.kind === 'wildcard') {
    const items = Array.isArray(data) ? data : isObj(data) ? Object.values(data) : [];
    return items.map((x) => selectSegs(x, rest));
  }
  if (s.kind === 'index') return Array.isArray(data) ? selectSegs(data[s.index], rest) : undefined;
  if (isObj(data) && Object.hasOwn(data, s.key)) return selectSegs(data[s.key], rest);
  return undefined;
}

/**
 * Projection keeping structure: fields ["ethereum.usd", "items[*].name"] →
 * { ethereum: { usd }, items: [{ name }, ...] }. Missing paths are skipped.
 */
export function project(data: unknown, fields: readonly string[]): unknown {
  let out: unknown = undefined;
  for (const f of fields) {
    const segs = parsePath(f);
    out = merge(out, pick(data, segs));
  }
  return out === undefined ? null : out;
}

function pick(data: unknown, segs: PathSegment[]): unknown {
  if (segs.length === 0) return data;
  const [s, ...rest] = segs as [PathSegment, ...PathSegment[]];
  if (s.kind === 'wildcard') {
    if (Array.isArray(data)) return data.map((x) => pick(x, rest));
    if (isObj(data)) {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        const p = pick(v, rest);
        if (p !== undefined) o[k] = p;
      }
      return o;
    }
    return undefined;
  }
  if (s.kind === 'index') {
    if (!Array.isArray(data) || s.index >= data.length) return undefined;
    const p = pick(data[s.index], rest);
    if (p === undefined) return undefined;
    const arr: unknown[] = [];
    arr[s.index] = p;
    return arr;
  }
  if (!isObj(data) || !Object.hasOwn(data, s.key)) return undefined;
  const p = pick(data[s.key], rest);
  return p === undefined ? undefined : { [s.key]: p };
}

function merge(a: unknown, b: unknown): unknown {
  if (b === undefined) return a;
  if (a === undefined) return b;
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    const out: unknown[] = [];
    for (let i = 0; i < len; i++) out[i] = merge(a[i], b[i]);
    return out;
  }
  if (isObj(a) && isObj(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(out[k], v);
    return out;
  }
  return b;
}
