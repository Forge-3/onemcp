import { describe, expect, it } from 'vitest';
import { argsSkeleton, chevronClip } from './format';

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
