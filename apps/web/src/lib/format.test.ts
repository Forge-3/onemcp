import { describe, expect, it } from 'vitest';
import { argsSkeleton, chevronClip, fmtDate, relTime } from './format';

describe('argsSkeleton', () => {
  it('fills required args and defaults', () => {
    expect(
      argsSkeleton({
        required: ['ids', 'n'],
        properties: {
          ids: { type: 'string' },
          n: { type: 'integer' },
          vs: { type: 'string', default: 'usd' },
          opt: { type: 'string' },
        },
      }),
    ).toEqual({ ids: '', n: 0, vs: 'usd' });
  });
  it('prefers examples', () => {
    expect(argsSkeleton({ properties: {} }, { ids: 'ethereum' })).toEqual({ ids: 'ethereum' });
  });
});

describe('fmtDate', () => {
  it('formats in en-US and shows a dash for nothing', () => {
    expect(fmtDate(new Date(2026, 8, 30, 14, 5))).toMatch(/^9\/30\/26, 2:05\sPM$/);
    expect(fmtDate(null)).toBe('-');
  });
});

describe('relTime', () => {
  it('picks the coarsest unit and says never for nothing', () => {
    const now = Date.parse('2026-09-30T12:00:00Z');
    const ago = (s: number) => new Date(now - s * 1000);
    expect(relTime(ago(45), now)).toBe('45s ago');
    expect(relTime(ago(180), now)).toBe('3 min ago');
    expect(relTime(ago(7200), now)).toBe('2 h ago');
    expect(relTime(ago(86400), now)).toBe('1 day ago');
    expect(relTime(ago(5 * 86400), now)).toBe('5 days ago');
    expect(relTime(undefined, now)).toBe('never');
  });
});

describe('chevronClip', () => {
  it('gives the first step a flat left edge and the last a flat right edge', () => {
    expect(chevronClip(0, 4)).not.toContain('14px 50%');
    expect(chevronClip(0, 4)).toContain('100% 50%');
    expect(chevronClip(1, 4)).toContain('14px 50%');
    expect(chevronClip(1, 4)).toContain('100% 50%');
    expect(chevronClip(3, 4)).toContain('14px 50%');
    expect(chevronClip(3, 4)).not.toContain('100% 50%');
  });
  it('leaves a single step unclipped', () => {
    expect(chevronClip(0, 1)).toBe('none');
  });
});
