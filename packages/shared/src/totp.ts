import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** RFC 6238 time-based one-time passwords (HMAC-SHA1, 6 digits, 30 s steps): what every authenticator app speaks. */
export const TOTP_STEP_S = 30;
export const TOTP_DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A fresh 160-bit secret (the size RFC 4226 recommends), base32-encoded for authenticator apps. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The code for one time step (`Math.floor(unixSeconds / 30)`). */
export function totpAt(secretB32: string, step: number, digits = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = h[h.length - 1]! & 0x0f;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepOf = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_S);

export interface TotpCheck {
  ok: boolean;
  /** The step the code matched: store it, and refuse any code for a step at or below it (no replay). */
  step?: number;
}

/**
 * Checks a code against the current step and `window` steps either side (clock drift). A code for a step at
 * or below `lastStep` is refused, so a code that was already used (or sniffed after use) cannot be replayed
 * inside its validity window. All candidate steps are compared in constant time.
 */
export function verifyTotp(
  secretB32: string,
  code: string,
  opts: { nowMs?: number; window?: number; lastStep?: number | bigint | null } = {},
): TotpCheck {
  if (!/^\d{6}$/.test(code)) return { ok: false };
  const now = stepOf(opts.nowMs ?? Date.now());
  const window = opts.window ?? 1;
  const last = opts.lastStep === null || opts.lastStep === undefined ? -1 : Number(opts.lastStep);
  let matched: number | undefined;
  for (let step = now - window; step <= now + window; step++) {
    const expected = Buffer.from(totpAt(secretB32, step));
    const got = Buffer.from(code);
    // Evaluate every step (no early exit) so timing does not reveal which one matched.
    if (timingSafeEqual(expected, got) && step > last && matched === undefined) matched = step;
  }
  return matched === undefined ? { ok: false } : { ok: true, step: matched };
}

/** The `otpauth://` URI authenticator apps import (also what a QR code would encode). */
export function otpauthUrl(o: { secret: string; account: string; issuer: string }): string {
  const label = `${encodeURIComponent(o.issuer)}:${encodeURIComponent(o.account)}`;
  const q = new URLSearchParams({
    secret: o.secret,
    issuer: o.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_S),
  });
  return `otpauth://totp/${label}?${q}`;
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I: read aloud or copied by hand

/** `XXXX-XXXX-XXXX`: 60 bits, single use. Shown once; only a hash is stored. */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function normalizeRecoveryCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}
