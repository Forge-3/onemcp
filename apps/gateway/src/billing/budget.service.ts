import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { getAccountBalance, withOrg, type Db } from '@onemcp/db';
import {
  billingKeys,
  dayKey,
  LUA_CAPTURE,
  LUA_INIT,
  LUA_RELEASE,
  LUA_RESERVE,
  monthKey,
  Money,
  OnemcpError,
  STREAMS,
  type CaptureEvent,
  type ReleaseEvent,
  type RequestContext,
  type ReserveEvent,
} from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { LRUCache } from 'lru-cache';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { DB, REDIS } from '../infra/tokens.js';
import type { OrgInfo } from '../policy/org.service.js';

export interface Reservation {
  id: string;
  orgId: string;
  keyId: string | null;
  amount: bigint;
  capabilityId: string;
}

export interface Charge {
  total: bigint;
  upstream: bigint;
  markup: bigint;
  providerSlug: string;
}

export interface BalanceSnapshot {
  wallet: bigint;
  held: bigint;
  limit: bigint;
  today: bigint;
  month: bigint;
}

const SPEND_TTL_S = 40 * 24 * 3600;

/** Budget holds in Redis (Lua), outbox to the ledger via stream. Postgres is read only once per org. */
@Injectable()
export class BudgetService {
  private readonly inited = new LRUCache<string, true>({ max: 100_000, ttl: 60_000 });

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
  ) {}

  /** Initialize the Redis mirror from the ledger (wallet for prepaid, receivable for postpaid). */
  async ensureInit(org: OrgInfo): Promise<void> {
    if (this.inited.get(org.id)) return;
    const key = billingKeys.balance(org.id);
    if (!(await this.redis.exists(key))) {
      const type = org.billingMode === 'postpaid' ? 'receivable' : 'wallet';
      const wallet = await withOrg(this.db, org.id, (tx) => getAccountBalance(tx, org.id, type));
      await this.redis.eval(
        LUA_INIT,
        1,
        key,
        wallet.toString(),
        org.creditLimitMicros.toString(),
        org.billingMode,
      );
    }
    this.inited.set(org.id, true);
  }

  private spendKeys(orgId: string, keyId: string | null, now = new Date()): string[] {
    const d = dayKey(now);
    const m = monthKey(now);
    const k = keyId ?? '_';
    return [
      billingKeys.spendDay(orgId, d),
      billingKeys.spendMonth(orgId, m),
      billingKeys.keySpendDay(orgId, k, d),
      billingKeys.keySpendMonth(orgId, k, m),
    ];
  }

  async reserve(
    ctx: RequestContext,
    org: OrgInfo,
    keyLimits: { daily: bigint | null; monthly: bigint | null },
    amount: bigint,
    capabilityId: string,
    idempotencyKey: string | null,
  ): Promise<Reservation> {
    await this.ensureInit(org);
    const id = randomUUID();
    const expiresAt = Date.now() + this.cfg.GATEWAY_RESERVATION_TTL_MS;
    const ev: ReserveEvent = {
      type: 'reserve',
      reservationId: id,
      orgId: org.id,
      keyId: ctx.keyId,
      capabilityId,
      amountMicros: amount.toString(),
      idempotencyKey,
      expiresAt: new Date(expiresAt).toISOString(),
      at: new Date().toISOString(),
    };
    const lim = (v: bigint | null) => (v === null ? '-1' : v.toString());
    const r = (await this.redis.eval(
      LUA_RESERVE,
      8,
      billingKeys.balance(org.id),
      billingKeys.reservation(org.id, id),
      billingKeys.expiryIndex,
      ...this.spendKeys(org.id, ctx.keyId),
      STREAMS.billing,
      amount.toString(),
      String(this.cfg.GATEWAY_RESERVATION_TTL_MS),
      String(expiresAt),
      billingKeys.expiryMember(org.id, id),
      lim(org.dailyLimitMicros),
      lim(org.monthlyLimitMicros),
      lim(keyLimits.daily),
      lim(keyLimits.monthly),
      JSON.stringify(ev),
    )) as string[];
    switch (r[0]) {
      case 'OK':
        return { id, orgId: org.id, keyId: ctx.keyId, amount, capabilityId };
      case 'NOINIT':
        this.inited.delete(org.id);
        await this.ensureInit(org);
        return this.reserve(ctx, org, keyLimits, amount, capabilityId, idempotencyKey);
      case 'FUNDS':
        throw new OnemcpError(
          'INSUFFICIENT_FUNDS',
          `Insufficient funds: this call needs up to ${Money.toUsdString(amount, { minDecimals: 0 })}. Top up in the dashboard.`,
        );
      case 'BUDGET':
        throw new OnemcpError(
          'BUDGET_EXCEEDED',
          `Spend limit reached (${String(r[1]).replace('_', ' ')}).`,
        );
      default:
        throw new OnemcpError('INTERNAL', 'Budget reservation failed.');
    }
  }

  async capture(
    resv: Reservation,
    charge: Charge,
    mode: 'prepaid' | 'postpaid',
  ): Promise<'OK' | 'LATE'> {
    const ev: CaptureEvent = {
      type: 'capture',
      reservationId: resv.id,
      txKey: `capture:${resv.id}`,
      orgId: resv.orgId,
      keyId: resv.keyId,
      capabilityId: resv.capabilityId,
      providerSlug: charge.providerSlug,
      mode,
      totalMicros: charge.total.toString(),
      upstreamMicros: charge.upstream.toString(),
      markupMicros: charge.markup.toString(),
      at: new Date().toISOString(),
    };
    const r = (await this.redis.eval(
      LUA_CAPTURE,
      8,
      billingKeys.balance(resv.orgId),
      billingKeys.reservation(resv.orgId, resv.id),
      billingKeys.expiryIndex,
      ...this.spendKeys(resv.orgId, resv.keyId),
      STREAMS.billing,
      charge.total.toString(),
      billingKeys.expiryMember(resv.orgId, resv.id),
      String(SPEND_TTL_S),
      JSON.stringify(ev),
    )) as string[];
    return r[0] === 'OK' ? 'OK' : 'LATE';
  }

  async release(resv: Reservation, reason: ReleaseEvent['reason']): Promise<void> {
    const ev: ReleaseEvent = {
      type: 'release',
      reservationId: resv.id,
      orgId: resv.orgId,
      reason,
      at: new Date().toISOString(),
    };
    await this.redis.eval(
      LUA_RELEASE,
      4,
      billingKeys.balance(resv.orgId),
      billingKeys.reservation(resv.orgId, resv.id),
      billingKeys.expiryIndex,
      STREAMS.billing,
      billingKeys.expiryMember(resv.orgId, resv.id),
      JSON.stringify(ev),
    );
  }

  async balance(org: OrgInfo, keyId: string | null): Promise<BalanceSnapshot> {
    await this.ensureInit(org);
    const [d, m] = this.spendKeys(org.id, keyId);
    const [bal, today, month] = await Promise.all([
      this.redis.hmget(billingKeys.balance(org.id), 'wallet', 'held', 'limit'),
      this.redis.get(d!),
      this.redis.get(m!),
    ]);
    return {
      wallet: BigInt(bal[0] ?? '0'),
      held: BigInt(bal[1] ?? '0'),
      limit: BigInt(bal[2] ?? '0'),
      today: BigInt(today ?? '0'),
      month: BigInt(month ?? '0'),
    };
  }
}
