import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  generateApiKey,
  hashApiKeySecret,
  hashPassword,
  parseApiKey,
  verifyPassword,
} from './crypto.js';

describe('crypto helpers', () => {
  it('canonical JSON is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: 2n, c: [3, { z: 1, y: 2 }] } })).toBe(
      canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2n }, b: 1 }),
    );
  });

  it('generates and parses API keys', () => {
    const { key, prefix, secret } = generateApiKey('test');
    expect(key.startsWith('omcp_test_')).toBe(true);
    expect(parseApiKey(key)).toEqual({ env: 'test', prefix, secret });
    expect(parseApiKey('omcp_live_short_x')).toBeNull();
    expect(parseApiKey(`${key}\r\n`)).toBeNull();
    expect(hashApiKeySecret('p', secret)).not.toContain(secret);
  });

  it('hashes and verifies passwords', async () => {
    const h = await hashPassword('s3cret-pass');
    expect(await verifyPassword('s3cret-pass', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});
