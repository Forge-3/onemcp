import { project, selectPath, type CapabilityManifest } from '@onemcp/connector-sdk';
import { encodeForAgent, OnemcpError, type AgentFormat } from '@onemcp/shared';

export interface PageCursor {
  /** Upstream page/offset/cursor value, if any. */
  p?: string | number;
  /** Local offset into the truncated array. */
  o?: number;
  /** Path of the truncated array ('' = root). */
  a?: string;
}

export function encodeCursor(c: PageCursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

export function decodeCursor(s: string | null | undefined): PageCursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as PageCursor;
    if (typeof c !== 'object' || c === null) throw new Error('bad');
    if (c.o !== undefined && (!Number.isInteger(c.o) || c.o < 0)) throw new Error('bad');
    if (c.p !== undefined && typeof c.p !== 'string' && typeof c.p !== 'number')
      throw new Error('bad');
    if (c.a !== undefined && typeof c.a !== 'string') throw new Error('bad');
    return c;
  } catch {
    throw new OnemcpError('INVALID_ARGS', 'Invalid cursor.');
  }
}

/**
 * ~4 characters per token of the text the agent will actually receive (`format`), so `max_tokens`
 * bounds real output — cheap, deterministic, slightly conservative.
 */
export function estimateTokens(v: unknown, format: AgentFormat = 'json'): number {
  return Math.ceil(encodeForAgent(v, format).length / 4);
}

export interface Selected {
  data: unknown;
  /** Upstream next page value (before local truncation). */
  nextUpstream: string | number | null;
}

/** Parse the upstream body and apply `response.select`, detecting JSON-RPC style errors. */
export function selectResponse(
  body: Buffer,
  contentType: string,
  cap: CapabilityManifest,
  page: string | number | undefined,
): Selected {
  const text = body.toString('utf8');
  let parsed: unknown = text;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  const selected = typeof parsed === 'string' ? parsed : selectPath(parsed, cap.response.select);
  if (selected === undefined && parsed && typeof parsed === 'object' && 'error' in parsed) {
    const err = (parsed as { error: unknown }).error;
    const msg =
      typeof err === 'object' && err && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
    throw new OnemcpError('UPSTREAM_ERROR', `Upstream error: ${msg}`.slice(0, 180));
  }
  let nextUpstream: string | number | null = null;
  const pg = cap.pagination;
  if (pg) {
    const len = Array.isArray(selected) ? selected.length : 0;
    const current = page ?? pg.start;
    if (pg.style === 'page' && len > 0) nextUpstream = Number(current) + 1;
    if (pg.style === 'offset' && len > 0) nextUpstream = Number(current) + len;
    if (pg.style === 'cursor' && pg.next_cursor_path) {
      const v = selectPath(parsed, pg.next_cursor_path);
      nextUpstream = typeof v === 'string' || typeof v === 'number' ? v : null;
    }
    if (pg.page_size && len < pg.page_size) nextUpstream = null;
  }
  return { data: selected === undefined ? null : selected, nextUpstream };
}

function getAt(root: unknown, path: string): unknown {
  return path === '' ? root : selectPath(root, path);
}

function setAt(root: unknown, path: string, value: unknown): unknown {
  if (path === '') return value;
  const keys = path.split('.');
  const clone = Array.isArray(root) ? [...root] : { ...(root as Record<string, unknown>) };
  let cur = clone as Record<string, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    const next = cur[k];
    cur[k] = Array.isArray(next) ? [...next] : { ...(next as Record<string, unknown>) };
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]!] = value;
  return clone;
}

/** Largest array (by serialized size) within depth 3 of plain object keys. */
function largestArrayPath(
  v: unknown,
  prefix = '',
  depth = 0,
): { path: string; size: number } | null {
  if (Array.isArray(v)) return { path: prefix, size: JSON.stringify(v).length };
  if (!v || typeof v !== 'object' || depth >= 3) return null;
  let best: { path: string; size: number } | null = null;
  for (const [k, child] of Object.entries(v)) {
    if (!/^[A-Za-z0-9_$-]+$/.test(k)) continue;
    const r = largestArrayPath(child, prefix ? `${prefix}.${k}` : k, depth + 1);
    if (r && (!best || r.size > best.size)) best = r;
  }
  return best;
}

export interface Shaped {
  data: unknown;
  truncated: boolean;
  nextCursor: string | null;
}

/**
 * Shape selected data for the agent: resume from a local cursor, project `fields`, and fit `maxTokens`
 * by truncating the largest array (with a cursor to continue) or, as a last resort, the text.
 */
export function shape(
  selected: Selected,
  opts: {
    fields?: string[] | undefined;
    maxTokens: number;
    cursor: PageCursor | null;
    page: string | number | undefined;
    format?: AgentFormat;
  },
): Shaped {
  const format = opts.format ?? 'json';
  let data = selected.data;
  const startOffset = opts.cursor?.o ?? 0;
  const arrPath = opts.cursor?.a;
  if (startOffset > 0 && arrPath !== undefined) {
    const arr = getAt(data, arrPath);
    if (Array.isArray(arr)) data = setAt(data, arrPath, arr.slice(startOffset));
  }
  if (opts.fields?.length) data = project(data, opts.fields);

  const upstreamNext = (): string | null =>
    selected.nextUpstream !== null ? encodeCursor({ p: selected.nextUpstream }) : null;
  if (estimateTokens(data, format) <= opts.maxTokens)
    return { data, truncated: false, nextCursor: upstreamNext() };

  const target = largestArrayPath(data);
  if (target) {
    const arr = getAt(data, target.path) as unknown[];
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (estimateTokens(setAt(data, target.path, arr.slice(0, mid)), format) <= opts.maxTokens)
        lo = mid;
      else hi = mid - 1;
    }
    if (lo > 0) {
      const cursor: PageCursor = { o: startOffset + lo, a: target.path };
      if (opts.page !== undefined) cursor.p = opts.page;
      return {
        data: setAt(data, target.path, arr.slice(0, lo)),
        truncated: true,
        nextCursor: encodeCursor(cursor),
      };
    }
  }
  const text = encodeForAgent(data, format);
  return {
    data: `${text.slice(0, Math.max(0, opts.maxTokens * 4 - 20))}…[truncated]`,
    truncated: true,
    nextCursor: null,
  };
}
