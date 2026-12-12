export function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '-';
  return new Date(d).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
}

/** Coarse "time ago" label: "45s ago", "3 min ago", "2 h ago", "1 day ago", "5 days ago". */
export function relTime(d: string | Date | null | undefined, now = Date.now()): string {
  if (!d) return 'never';
  const s = Math.round((now - new Date(d).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const days = Math.round(s / 86400);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function pretty(v: unknown): string {
  return JSON.stringify(v, null, 2);
}

/** Build a skeleton args object from a JSON schema (required + defaults) for the playground editor. */
export function argsSkeleton(
  schema: {
    properties?: Record<string, { type?: string | string[]; default?: unknown; enum?: unknown[] }>;
    required?: string[];
  },
  example?: Record<string, unknown>,
): Record<string, unknown> {
  if (example) return { ...example };
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (p.default !== undefined) out[k] = p.default;
    else if (schema.required?.includes(k))
      out[k] =
        p.enum?.[0] ??
        (p.type === 'integer' || p.type === 'number' ? 0 : p.type === 'boolean' ? false : '');
  }
  return out;
}

/** clip-path of step `i` of `n` in a chevron band (first: flat left edge, last: flat right edge). */
export function chevronClip(i: number, n: number): string {
  const tip = 'calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%';
  if (i === n - 1) return i === 0 ? 'none' : 'polygon(0 0, 100% 0, 100% 100%, 0 100%, 14px 50%)';
  return i === 0 ? `polygon(0 0, ${tip}, 0 100%)` : `polygon(0 0, ${tip}, 0 100%, 14px 50%)`;
}
