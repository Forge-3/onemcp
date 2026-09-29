import { describe, expect, it } from 'vitest';
import { fillDays, fmtTrend, parseTaskRef, priorityLevel, trendTone } from './analytics';

describe('fmtTrend', () => {
  it('formats growth, decline, no baseline and no change', () => {
    expect(fmtTrend(12.5)).toBe('+12,5 %');
    expect(fmtTrend(-8)).toBe('−8 %');
    expect(fmtTrend(null)).toBe('nowe');
    expect(fmtTrend(0)).toBe('—');
    expect(fmtTrend(undefined)).toBe('—');
  });
});

describe('trendTone', () => {
  it('reads growth as good for usage and as a warning for gaps', () => {
    expect(trendTone(20)).toBe('text-emerald-300');
    expect(trendTone(-20)).toBe('text-amber-300');
    expect(trendTone(20, true)).toBe('text-amber-300');
    expect(trendTone(-20, true)).toBe('text-emerald-300');
    expect(trendTone(0)).toBe('text-muted');
  });
});

describe('priorityLevel', () => {
  it('buckets the priority', () => {
    expect(priorityLevel(20)).toBe('wysoki');
    expect(priorityLevel(6)).toBe('średni');
    expect(priorityLevel(1)).toBe('niski');
  });
});

describe('fillDays', () => {
  it('fills missing days with zero and keeps the order', () => {
    const now = Date.parse('2026-09-30T12:00:00Z');
    const out = fillDays([{ day: '2026-09-29', calls: 5 }], 3, (r) => r?.calls ?? 0, now);
    expect(out).toEqual([
      { label: '2026-09-28', value: 0 },
      { label: '2026-09-29', value: 5 },
      { label: '2026-09-30', value: 0 },
    ]);
  });
});

describe('parseTaskRef', () => {
  it('accepts OMCP ids, treats empty as clear and rejects the rest', () => {
    expect(parseTaskRef(' OMCP-1010 ')).toEqual({ ok: true, value: 'OMCP-1010' });
    expect(parseTaskRef('')).toEqual({ ok: true, value: null });
    expect(parseTaskRef('TASK-1')).toEqual({ ok: false });
    expect(parseTaskRef('OMCP-12')).toEqual({ ok: false });
  });
});
