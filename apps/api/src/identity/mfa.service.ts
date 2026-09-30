import { Inject, Injectable } from '@nestjs/common';
import { withSystem, type Db, type Tx } from '@onemcp/db';
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCode,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  sha256Hex,
  verifyTotp,
  type KmsProvider,
  type MfaCode,
} from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { ApiError } from '../common/http-error.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { DB, KMS, REDIS } from '../infra/tokens.js';

export const RECOVERY_CODES = 10;
const ISSUER = 'onemcp';

// Required callback keeps the security change and its audit in one database transaction.
type MfaAudit = (tx: Tx) => Promise<unknown>;

const recoveryHash = (c: string) => sha256Hex(`onemcp:mfa-recovery:${normalizeRecoveryCode(c)}`);

/**
 * TOTP second factor (OMCP-904, ASVS V2.8). The secret is envelope-encrypted with the KMS, a code is accepted
 * once (the matched time step is stored and never accepted again), attempts are throttled per user, and
 * recovery codes are stored hashed and burn on use.
 */
@Injectable()
export class MfaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(KMS) private readonly kms: KmsProvider,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
  ) {}

  private row(userId: string) {
    return withSystem(this.db, 'mfa: load factor', (tx) =>
      tx.userMfa.findUnique({ where: { userId } }),
    );
  }

  async status(userId: string) {
    const r = await this.row(userId);
    return {
      enabled: !!r?.enabledAt,
      pendingSetup: !!r && !r.enabledAt,
      recoveryCodesLeft: r?.enabledAt ? r.recoveryHashes.length : 0,
    };
  }

  async isEnabled(userId: string): Promise<boolean> {
    return !!(await this.row(userId))?.enabledAt;
  }

  async sessionVersion(userId: string): Promise<string | undefined> {
    const r = await this.row(userId);
    return r?.enabledAt ? sha256Hex(Buffer.from(r.ciphertext)) : undefined;
  }

  private async throttle(userId: string): Promise<void> {
    const k = `omcp:api:throttle:mfa:${userId}`;
    const n = Number(
      await this.redis.eval(
        'local n = redis.call("INCR", KEYS[1]); if n == 1 then redis.call("EXPIRE", KEYS[1], 300) end; return n',
        1,
        k,
      ),
    );
    if (n > this.cfg.MFA_THROTTLE_MAX)
      throw new ApiError('RATE_LIMITED', 'Too many attempts; try again in a few minutes.');
  }

  /** Starts (or restarts) enrolment: a new secret that does nothing until `enable` proves it. */
  async setup(userId: string, email: string) {
    const existing = await this.row(userId);
    if (existing?.enabledAt)
      throw new ApiError('CONFLICT', 'Two-factor authentication is already on.');
    const secret = generateTotpSecret();
    const enc = await encryptSecret(this.kms, secret);
    const data = {
      ciphertext: new Uint8Array(enc.ciphertext),
      iv: new Uint8Array(enc.iv),
      authTag: new Uint8Array(enc.authTag),
      dekWrapped: new Uint8Array(enc.dekWrapped),
      kmsProvider: enc.kmsProvider,
      kmsKeyId: enc.kmsKeyId,
      enabledAt: null,
      lastStep: null,
      recoveryHashes: [],
    };
    await withSystem(this.db, 'mfa: start enrolment', async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const current = await tx.userMfa.findUnique({ where: { userId } });
      if (current?.enabledAt)
        throw new ApiError('CONFLICT', 'Two-factor authentication is already on.');
      await tx.userMfa.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    });
    return { secret, otpauthUrl: otpauthUrl({ secret, account: email, issuer: ISSUER }) };
  }

  private async secretOf(r: NonNullable<Awaited<ReturnType<MfaService['row']>>>) {
    return decryptSecret(this.kms, r);
  }

  /**
   * Accepts a code once. Two requests carrying the same code race on a compare-and-set of the step, and only
   * one wins. Returns false for any wrong, replayed or expired code.
   */
  private async checkTotp(
    userId: string,
    r: NonNullable<Awaited<ReturnType<MfaService['row']>>>,
    code: string,
  ): Promise<boolean> {
    const v = verifyTotp(await this.secretOf(r), code, { lastStep: r.lastStep });
    if (!v.ok || v.step === undefined) return false;
    const won = await withSystem(
      this.db,
      'mfa: consume time step',
      (tx) =>
        tx.$executeRaw`UPDATE "UserMfa" SET "lastStep" = ${BigInt(v.step!)}
        WHERE "userId" = ${userId} AND "ciphertext" = ${r.ciphertext} AND "enabledAt" IS NOT NULL AND ("lastStep" IS NULL OR "lastStep" < ${BigInt(v.step!)})`,
    );
    return won === 1;
  }

  private async useRecovery(userId: string, ciphertext: Uint8Array, raw: string): Promise<boolean> {
    const h = recoveryHash(raw);
    return withSystem(this.db, 'mfa: burn recovery code', async (tx) => {
      // The array_remove is part of the same statement as the membership test, so a code used twice at once
      // succeeds for exactly one of the two.
      const n = await tx.$executeRaw`UPDATE "UserMfa"
        SET "recoveryHashes" = array_remove("recoveryHashes", ${h})
        WHERE "userId" = ${userId} AND "ciphertext" = ${ciphertext} AND "enabledAt" IS NOT NULL AND ${h} = ANY("recoveryHashes")`;
      return n === 1;
    });
  }

  /** Verifies a sign-in / sensitive-action challenge. Throws UNAUTHENTICATED on any failure. */
  async verify(userId: string, input: MfaCode): Promise<string> {
    await this.throttle(userId);
    const r = await this.row(userId);
    if (!r?.enabledAt) throw new ApiError('UNAUTHENTICATED', 'Invalid code.');
    const ok = input.code
      ? await this.checkTotp(userId, r, input.code.trim())
      : input.recoveryCode
        ? await this.useRecovery(userId, r.ciphertext, input.recoveryCode)
        : false;
    if (!ok) throw new ApiError('UNAUTHENTICATED', 'Invalid code.');
    return sha256Hex(Buffer.from(r.ciphertext));
  }

  private newRecoveryCodes() {
    const codes = Array.from({ length: RECOVERY_CODES }, generateRecoveryCode);
    return { codes, hashes: codes.map(recoveryHash) };
  }

  /** Turns the factor on after the first valid code; returns the recovery codes, shown once. */
  async enable(
    userId: string,
    code: string,
    audit: MfaAudit,
  ): Promise<{ recoveryCodes: string[]; mfaVersion: string }> {
    await this.throttle(userId);
    const r = await this.row(userId);
    if (!r) throw new ApiError('BAD_REQUEST', 'Start setup first.');
    if (r.enabledAt) throw new ApiError('CONFLICT', 'Two-factor authentication is already on.');
    const v = verifyTotp(await this.secretOf(r), code.trim());
    if (!v.ok || v.step === undefined) throw new ApiError('BAD_REQUEST', 'Invalid code.');
    const { codes, hashes } = this.newRecoveryCodes();
    const done = await withSystem(this.db, 'mfa: enable', async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      const updated = await tx.userMfa.updateMany({
        where: { userId, enabledAt: null, ciphertext: r.ciphertext },
        data: { enabledAt: new Date(), lastStep: BigInt(v.step!), recoveryHashes: hashes },
      });
      if (updated.count === 1) await audit(tx);
      return updated;
    });
    if (done.count !== 1)
      throw new ApiError('CONFLICT', 'Two-factor authentication is already on.');
    return { recoveryCodes: codes, mfaVersion: sha256Hex(Buffer.from(r.ciphertext)) };
  }

  /** New recovery codes; the old ones stop working. Needs a current code. */
  async regenerateRecoveryCodes(userId: string, input: MfaCode): Promise<string[]> {
    const version = await this.verify(userId, input);
    const r = await this.row(userId);
    if (!r || sha256Hex(Buffer.from(r.ciphertext)) !== version)
      throw new ApiError('UNAUTHENTICATED', 'Factor changed.');
    const { codes, hashes } = this.newRecoveryCodes();
    const updated = await withSystem(this.db, 'mfa: new recovery codes', (tx) =>
      tx.userMfa.updateMany({
        where: { userId, ciphertext: r.ciphertext, enabledAt: { not: null } },
        data: { recoveryHashes: hashes },
      }),
    );
    if (updated.count !== 1) throw new ApiError('UNAUTHENTICATED', 'Factor changed.');
    return codes;
  }

  /** Turns the factor off; needs a current code, so a stolen session alone cannot do it. */
  async disable(userId: string, input: MfaCode, audit: MfaAudit): Promise<void> {
    const version = await this.verify(userId, input);
    const r = await this.row(userId);
    if (!r || sha256Hex(Buffer.from(r.ciphertext)) !== version)
      throw new ApiError('UNAUTHENTICATED', 'Factor changed.');
    const removed = await withSystem(this.db, 'mfa: disable', async (tx) => {
      const result = await tx.userMfa.deleteMany({ where: { userId, ciphertext: r.ciphertext } });
      if (result.count === 1) await audit(tx);
      return result;
    });
    if (removed.count !== 1) throw new ApiError('UNAUTHENTICATED', 'Factor changed.');
  }

  /** Operator reset; audit failure rolls back the factor removal. */
  async reset(userId: string, audit: MfaAudit): Promise<boolean> {
    const r = await withSystem(this.db, 'mfa: operator reset', async (tx) => {
      const removed = await tx.userMfa.deleteMany({ where: { userId } });
      if (removed.count > 0) await audit(tx);
      return removed;
    });
    return r.count > 0;
  }
}
