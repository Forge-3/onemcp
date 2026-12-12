import { describe, expect, it } from 'vitest';
import {
  consoleBase,
  fillDays,
  fmtPct,
  fmtPosition,
  fmtTrend,
  parseTaskRef,
  priorityLevel,
  priorityTone,
  trendTone,
} from './analytics';

describe('fmtTrend', () => {
  it('formats growth, decline, no baseline and no change', () => {
    expect(fmtTrend(12.5)).toBe('+12.5%');
    expect(fmtTrend(-8)).toBe('−8%');
    expect(fmtTrend(1234.56)).toBe('+1,234.6%');
    expect(fmtTrend(null)).toBe('new');
    expect(fmtTrend(0)).toBe('-');
    expect(fmtTrend(undefined)).toBe('-');
  });
});

describe('trendTone', () => {
  it('reads growth as good for usage and as a warning for gaps', () => {
    expect(trendTone(20)).toBe('text-ok');
    expect(trendTone(-20)).toBe('text-warn');
    expect(trendTone(20, true)).toBe('text-warn');
    expect(trendTone(-20, true)).toBe('text-ok');
    expect(trendTone(0)).toBe('text-muted');
  });
});

describe('priorityLevel', () => {
  it('buckets the priority', () => {
    expect(priorityLevel(20)).toBe('high');
    expect(priorityLevel(6)).toBe('medium');
    expect(priorityLevel(1)).toBe('low');
  });
  it('colours the priority by level', () => {
    expect(priorityTone(20)).toBe('text-err');
    expect(priorityTone(6)).toBe('text-warn');
    expect(priorityTone(1)).toBe('text-muted');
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

describe('fmtPosition', () => {
  it('shows one decimal and a dash when there is no position', () => {
    expect(fmtPosition(1.2857)).toBe('1.3');
    expect(fmtPosition(2)).toBe('2.0');
    expect(fmtPosition(null)).toBe('-');
    expect(fmtPosition(undefined)).toBe('-');
  });
});

describe('consoleBase', () => {
  it('maps the view scope to the api door', () => {
    expect(consoleBase('admin')).toBe('/v1/admin/console');
    expect(consoleBase('developer')).toBe('/v1/developer/console');
  });
});

describe('fmtPct', () => {
  it('uses a decimal point, at most one decimal and a dash for nothing', () => {
    expect(fmtPct(22.5)).toBe('22.5%');
    expect(fmtPct(50)).toBe('50%');
    expect(fmtPct(14.29)).toBe('14.3%');
    expect(fmtPct(null)).toBe('-');
  });
});
