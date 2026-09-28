import { decode as decodeToon, encode as encodeToon } from '@toon-format/toon';

/**
 * Text format of meta-tool results sent to the agent (docs/meta-tools.md, ADR 0012).
 * `toon` (default) writes uniform arrays as one header plus CSV-like rows, so key names are paid once,
 * and falls back to minified JSON for a response where TOON would not be smaller (e.g. arrays of tuples);
 * `json` is always minified JSON, for clients that parse results programmatically.
 */
export const AGENT_FORMATS = ['toon', 'json'] as const;
export type AgentFormat = (typeof AGENT_FORMATS)[number];
export const DEFAULT_AGENT_FORMAT: AgentFormat = 'toon';

/** Header and query parameter a client uses to pick the format. */
export const AGENT_FORMAT_HEADER = 'x-onemcp-format';

/** Lenient on the hot path: an unknown or missing value falls back to the default instead of failing the call. */
export function parseAgentFormat(value: unknown): AgentFormat {
  const v = (Array.isArray(value) ? value[0] : value) as unknown;
  if (typeof v !== 'string') return DEFAULT_AGENT_FORMAT;
  const norm = v.trim().toLowerCase();
  return (AGENT_FORMATS as readonly string[]).includes(norm)
    ? (norm as AgentFormat)
    : DEFAULT_AGENT_FORMAT;
}

/**
 * TOON must be at least this much shorter (in characters) than JSON to be used. Characters are only a proxy for
 * tokens: TOON's unquoted text tokenizes a little worse per character, so a marginal win in characters can
 * be a loss in tokens (measured in ADR 0012).
 */
const TOON_MAX_RATIO = 0.9;

export function encodeForAgent(value: unknown, format: AgentFormat): string {
  const json = JSON.stringify(value) ?? 'null';
  if (format === 'json') return json;
  const toon = encodeToon(tabularize(value));
  return toon.length <= json.length * TOON_MAX_RATIO ? toon : json;
}

/**
 * For display/logging of results already sent to an agent: JSON if the encoder fell back, TOON otherwise,
 * the raw text if neither parses. Never used to execute anything.
 */
export function decodeAgentText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    try {
      return decodeToon(text);
    } catch {
      return text;
    }
  }
}

/**
 * Agent-supplied `args` given as text (the "both standards" input side): JSON object text or TOON text that
 * decodes to an object. Returns null when it is neither — the caller reports INVALID_ARGS. Pure parsing only.
 */
export function decodeArgsText(text: string): Record<string, unknown> | null {
  const t = text.trim();
  if (t === '') return {};
  let v: unknown;
  try {
    v = JSON.parse(t) as unknown;
  } catch {
    try {
      v = decodeToon(t);
    } catch {
      return null;
    }
  }
  return isPlainObject(v) ? v : null;
}

type Row = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Row =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isPrimitive = (v: unknown): boolean => v === null || typeof v !== 'object';

/** Nested plain objects become dotted columns (`roi.times`); returns null on a key collision. */
function flattenRow(row: Row, prefix = '', out: Row = {}): Row | null {
  for (const [k, v] of Object.entries(row)) {
    const key = prefix + k;
    if (isPlainObject(v) && Object.keys(v).length > 0) {
      if (!flattenRow(v, `${key}.`, out)) return null;
    } else {
      if (key in out) return null;
      out[key] = v;
    }
  }
  return out;
}

/**
 * Make near-uniform arrays of objects eligible for TOON's tabular form: flatten nested objects into dotted
 * columns and fill keys missing from some rows with null. Arrays whose rows still hold arrays (or collide)
 * are left as they are.
 */
export function tabularize(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(tabularize);
    if (items.length < 2 || !items.every(isPlainObject)) return items;
    const rows: Row[] = [];
    for (const item of items) {
      const flat = flattenRow(item);
      if (!flat || !Object.values(flat).every(isPrimitive)) return items;
      rows.push(flat);
    }
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return rows.map((r) => Object.fromEntries(columns.map((c) => [c, c in r ? r[c] : null])));
  }
  if (isPlainObject(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tabularize(v)]));
  return value;
}
