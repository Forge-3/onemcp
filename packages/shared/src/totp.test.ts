import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  stepOf,
  totpAt,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B: SHA-1 secret is the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('matches the RFC test vector at t=%i', (t, eight) => {
    // The RFC lists 8-digit codes; the 6-digit code is their last six digits.
    expect(totpAt(RFC_SECRET, stepOf(t * 1000), 8)).toBe(eight);
    expect(totpAt(RFC_SECRET, stepOf(t * 1000))).toBe(eight.slice(2));
  });

  it('round-trips base32 and rejects garbage', () => {
    const raw = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
    // Lower case, spaces, dashes and padding are tolerated (how apps display secrets).
    expect(base32Decode('jbsw y3dp-ehpk 3pxp==').equals(base32Decode('JBSWY3DPEHPK3PXP'))).toBe(
      true,
    );
    expect(() => base32Decode('not*base32')).toThrow(/invalid/);
  });

  it('generates 160-bit secrets that are never the same twice', () => {
    const a = generateTotpSecret();
    expect(base32Decode(a)).toHaveLength(20);
    expect(a).not.toBe(generateTotpSecret());
  });
});

describe('verifyTotp', () => {
  const secret = RFC_SECRET;
  const now = 1_111_111_111_000; // step 37037037
  const step = stepOf(now);

  it('accepts the current code and one step of clock drift either way, not two', () => {
    expect(verifyTotp(secret, totpAt(secret, step), { nowMs: now })).toEqual({ ok: true, step });
    expect(verifyTotp(secret, totpAt(secret, step - 1), { nowMs: now }).ok).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, step + 1), { nowMs: now }).ok).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, step - 2), { nowMs: now }).ok).toBe(false);
    expect(verifyTotp(secret, totpAt(secret, step + 2), { nowMs: now }).ok).toBe(false);
  });

  it('refuses a replay: a code for a step at or below the last accepted one', () => {
    const code = totpAt(secret, step);
    const first = verifyTotp(secret, code, { nowMs: now });
    expect(first.ok).toBe(true);
    expect(verifyTotp(secret, code, { nowMs: now, lastStep: first.step! }).ok).toBe(false);
    // The previous step's code is also below the marker now.
    expect(verifyTotp(secret, totpAt(secret, step - 1), { nowMs: now, lastStep: step }).ok).toBe(
      false,
    );
    // A later step still works.
    expect(verifyTotp(secret, totpAt(secret, step + 1), { nowMs: now, lastStep: step }).ok).toBe(
      true,
    );
    // lastStep may come from the database as a bigint.
    expect(verifyTotp(secret, code, { nowMs: now, lastStep: BigInt(step) }).ok).toBe(false);
  });

  it('rejects malformed input without throwing', () => {
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 345', ' 123456']) {
      expect(verifyTotp(secret, bad, { nowMs: now }).ok).toBe(false);
    }
  });

  it('a wrong secret never matches', () => {
    expect(verifyTotp(generateTotpSecret(), totpAt(secret, step), { nowMs: now }).ok).toBe(false);
  });
});

describe('enrolment helpers', () => {
  it('builds the URI authenticator apps import', () => {
    const u = new URL(
      otpauthUrl({ secret: 'JBSWY3DPEHPK3PXP', account: 'ada@example.com', issuer: 'onemcp' }),
    );
    expect(u.protocol).toBe('otpauth:');
    expect(u.hostname).toBe('totp');
    expect(decodeURIComponent(u.pathname)).toBe('/onemcp:ada@example.com');
    expect(u.searchParams.get('secret')).toBe('JBSWY3DPEHPK3PXP');
    expect(u.searchParams.get('issuer')).toBe('onemcp');
    expect(u.searchParams.get('digits')).toBe('6');
    expect(u.searchParams.get('period')).toBe('30');
  });

  it('recovery codes are 60 bits, unambiguous and normalise for comparison', () => {
    const c = generateRecoveryCode();
    expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(new Set(Array.from({ length: 200 }, generateRecoveryCode)).size).toBe(200);
    expect(normalizeRecoveryCode(` ${c.toLowerCase()} `)).toBe(c.replace(/-/g, ''));
  });
});
