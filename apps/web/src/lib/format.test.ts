import { describe, expect, it } from 'vitest';
import { argsSkeleton } from './format';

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
