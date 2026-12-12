/** Presentation helpers of the operator analytics view (OMCP-1304). */

export type GapStatus = 'open' | 'planned' | 'covered' | 'ignored';

export const GAP_STATUS_LABEL: Record<GapStatus, string> = {
  open: 'Open',
  planned: 'Planned',
  covered: 'Covered',
  ignored: 'Ignored',
};

/** "+12.5%" / "−8%" / "new" (no baseline) / "-" (nothing to compare). */
export function fmtTrend(pct: number | null | undefined): string {
  if (pct === null) return 'new';
  if (pct === undefined || pct === 0) return '-';
  const n = Math.abs(pct).toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `${pct > 0 ? '+' : '−'}${n}%`;
}

/** Growth in a demand column is good news for an API but a warning for a gap: the caller picks the tone. */
export function trendTone(pct: number | null | undefined, risingIsBad = false): string {
  if (pct === undefined || pct === 0) return 'text-muted';
  if (pct === null) return risingIsBad ? 'text-warn' : 'text-ok';
  const good = risingIsBad ? pct < 0 : pct > 0;
  return good ? 'text-ok' : 'text-warn';
}

/** Coarse label of a gap priority so the ranking is readable at a glance (thresholds: docs/analytics.md). */
export type PriorityLevel = 'high' | 'medium' | 'low';

export function priorityLevel(p: number): PriorityLevel {
  if (p >= 15) return 'high';
  if (p >= 6) return 'medium';
  return 'low';
}

const PRIORITY_TONE: Record<PriorityLevel, string> = {
  high: 'text-err',
  medium: 'text-warn',
  low: 'text-muted',
};

export function priorityTone(p: number): string {
  return PRIORITY_TONE[priorityLevel(p)];
}

/** Pad the daily series returned by the API (days without events are missing) into a full window. */
export function fillDays<T extends { day: string }>(
  rows: T[],
  days: number,
  pick: (r: T | undefined) => number,
  now = Date.now(),
): { label: string; value: number }[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return Array.from({ length: days }, (_, k) => {
    const day = new Date(now - (days - 1 - k) * 86_400_000).toISOString().slice(0, 10);
    return { label: day, value: pick(byDay.get(day)) };
  });
}

/** Validates the optional task reference typed in the triage form; empty means "clear". */
export function parseTaskRef(input: string): { ok: true; value: string | null } | { ok: false } {
  const v = input.trim();
  if (v === '') return { ok: true, value: null };
  return /^OMCP-\d{3,5}$/.test(v) ? { ok: true, value: v } : { ok: false };
}

/** Average position in search results, one decimal ("1.3"); "-" when there is none. */
export function fmtPosition(p: number | null | undefined): string {
  if (p === null || p === undefined) return '-';
  return p.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Search console API base for a view scope: platform admin (everything) or API owner (own capabilities). */
export function consoleBase(scope: 'admin' | 'developer'): string {
  return `/v1/${scope}/console`;
}

/** Percentage with at most one decimal ("22.5%"). */
export function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '-';
  return `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}
