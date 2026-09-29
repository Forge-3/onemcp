/** Presentation helpers of the operator analytics view (OMCP-1304). */

export type GapStatus = 'open' | 'planned' | 'covered' | 'ignored';

export const GAP_STATUS_LABEL: Record<GapStatus, string> = {
  open: 'Otwarta',
  planned: 'Zaplanowana',
  covered: 'Pokryta',
  ignored: 'Ignorowana',
};

/** "+12,5 %" / "−8 %" / "nowe" (no baseline) / "-" (nothing to compare). */
export function fmtTrend(pct: number | null | undefined): string {
  if (pct === null) return 'nowe';
  if (pct === undefined || pct === 0) return '-';
  const n = Math.abs(pct).toLocaleString('pl-PL', { maximumFractionDigits: 1 });
  return `${pct > 0 ? '+' : '−'}${n} %`;
}

/** Growth in a demand column is good news for an API but a warning for a gap: the caller picks the tone. */
export function trendTone(pct: number | null | undefined, risingIsBad = false): string {
  if (pct === undefined || pct === 0) return 'text-muted';
  if (pct === null) return risingIsBad ? 'text-amber-300' : 'text-emerald-300';
  const good = risingIsBad ? pct < 0 : pct > 0;
  return good ? 'text-emerald-300' : 'text-amber-300';
}

/** Coarse label of a gap priority so the ranking is readable at a glance (thresholds: docs/analytics.md). */
export function priorityLevel(p: number): 'wysoki' | 'średni' | 'niski' {
  if (p >= 15) return 'wysoki';
  if (p >= 6) return 'średni';
  return 'niski';
}

export function priorityTone(p: number): string {
  const l = priorityLevel(p);
  return l === 'wysoki' ? 'text-rose-300' : l === 'średni' ? 'text-amber-300' : 'text-muted';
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
