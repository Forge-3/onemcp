import { describe, expect, it } from 'vitest';
import { OnemcpError, sanitizeMessage } from './errors.js';
import { hasScope, isAllowedByPolicy } from './glob.js';

describe('OnemcpError', () => {
  it('serializes per contract', () => {
    const e = new OnemcpError('RATE_LIMITED', 'Too many requests.', { retryAfterS: 2 });
    expect(e.toJSON()).toEqual({
      error: { code: 'RATE_LIMITED', message: 'Too many requests.', retry_after_s: 2 },
    });
    expect(e.httpStatus).toBe(429);
  });

  it('wraps unknown errors as INTERNAL without leaking', () => {
    const e = OnemcpError.from(new Error('db password=hunter2'), 'c-1');
    expect(e.code).toBe('INTERNAL');
    expect(e.message).not.toContain('hunter2');
    expect(e.toJSON().error.correlation_id).toBe('c-1');
  });

  it('scrubs secrets and long messages', () => {
    expect(sanitizeMessage('bad key omcp_live_abc_def123')).toBe('bad key [redacted]');
    expect(sanitizeMessage('Authorization: Bearer abc.def')).not.toContain('abc.def');
    expect(sanitizeMessage('x'.repeat(500)).length).toBe(200);
  });
});

describe('scopes and policies', () => {
  it('checks scopes', () => {
    expect(hasScope(['search'], 'search')).toBe(true);
    expect(hasScope(['search'], 'call', 'a.b.c')).toBe(false);
    expect(hasScope(['call:coingecko.*'], 'call', 'coingecko.price.simple')).toBe(true);
    expect(hasScope(['call:coingecko.*'], 'call', 'etherscan.gas.oracle')).toBe(false);
    expect(hasScope(['*'], 'balance')).toBe(true);
  });

  it('applies deny over allow', () => {
    const p = { allow: ['coingecko.*', 'etherscan.*'], deny: ['etherscan.account.*'] };
    expect(isAllowedByPolicy(p, 'coingecko.price.simple')).toBe(true);
    expect(isAllowedByPolicy(p, 'etherscan.account.balance')).toBe(false);
    expect(isAllowedByPolicy(p, 'nbp.rates.table')).toBe(false);
    expect(isAllowedByPolicy({ allow: [], deny: [] }, 'x.y.z')).toBe(true);
    expect(isAllowedByPolicy(null, 'x.y.z')).toBe(true);
  });

  it('escapes regex metacharacters', () => {
    expect(isAllowedByPolicy({ allow: ['a.b'], deny: [] }, 'aXb')).toBe(false);
  });
});
