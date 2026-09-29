import { Inject, Injectable } from '@nestjs/common';
import { getAccountBalance, postLedgerTx, withOrg, withSystem, type Db, type Tx } from '@onemcp/db';
import {
  billingKeys,
  dayKey,
  LUA_CREDIT,
  LUA_SET_LIMIT,
  monthKey,
  type CaptureEvent,
} from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { DB, LOGGER, REDIS } from '../infra/tokens.js';

export type Counter = 'stripe_clearing';

/** Ledger operations of the control plane + keeping the gateway's Redis mirror in sync (exactly once). */
@Injectable()
export class LedgerService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  /** Mirror a posted ledger movement into Redis (idempotent by txKey). No-op if the mirror is not initialized. */
  async mirror(orgId: string, txKey: string, delta: bigint): Promise<void> {
    const r = await this.redis.eval(
      LUA_CREDIT,
      2,
      billingKeys.balance(orgId),
      billingKeys.appliedCredits(orgId),
      txKey,
      delta.toString(),
    );
    this.log.debug({ orgId, txKey, r }, 'redis mirror');
  }

  async syncLimit(orgId: string, limit: bigint, mode: string): Promise<void> {
    await this.redis.eval(LUA_SET_LIMIT, 1, billingKeys.balance(orgId), limit.toString(), mode);
  }

  /** Customer money in (top-up, invoice paid) or out (refund, dispute). `amount` > 0 credits the org. */
  async moveFunds(
    tx: Tx,
    p: {
      orgId: string;
      txKey: string;
      kind: string;
      amount: bigint;
      account: 'wallet' | 'receivable';
      /** Where the money comes from: Stripe (default) or an operator grant (OMCP-1107). */
      source?: 'stripe_clearing' | 'promo_credit';
      metadata?: Record<string, unknown>;
    },
  ): Promise<boolean> {
    const r = await postLedgerTx(tx, {
      txKey: p.txKey,
      kind: p.kind,
      orgId: p.orgId,
      ...(p.metadata ? { metadata: p.metadata } : {}),
      lines: [
        { orgId: null, type: p.source ?? 'stripe_clearing', amount: -p.amount },
        { orgId: p.orgId, type: p.account, amount: p.amount },
      ],
    });
    return r.created;
  }

  /** Post a gateway capture: org pays total; upstream cost and our revenue (markup + fee) are recognized. */
  async postCapture(tx: Tx, e: CaptureEvent): Promise<boolean> {
    const total = BigInt(e.totalMicros);
    if (total === 0n) return false;
    const upstream = BigInt(e.upstreamMicros);
    const revenue = total - upstream;
    const r = await postLedgerTx(tx, {
      txKey: e.txKey,
      kind: 'capture',
      orgId: e.orgId,
      metadata: {
        capabilityId: e.capabilityId,
        providerSlug: e.providerSlug,
        keyId: e.keyId,
        upstream: e.upstreamMicros,
        markup: e.markupMicros,
        reservationId: e.reservationId,
      },
      lines: [
        { orgId: e.orgId, type: e.mode === 'postpaid' ? 'receivable' : 'wallet', amount: -total },
        { orgId: null, type: 'upstream_cost', amount: upstream },
        { orgId: null, type: 'revenue_markup', amount: revenue },
      ],
    });
    return r.created;
  }

  /** Balance snapshot for the dashboard: ledger (truth) + in-flight holds and today/month spend (Redis). */
  async balance(orgId: string) {
    const org = await withOrg(this.db, orgId, (tx) =>
      tx.org.findUniqueOrThrow({ where: { id: orgId } }),
    );
    const account = org.billingMode === 'postpaid' ? 'receivable' : 'wallet';
    const ledger = await withOrg(this.db, orgId, (tx) => getAccountBalance(tx, orgId, account));
    const [bal, today, month] = await Promise.all([
      this.redis.hmget(billingKeys.balance(orgId), 'wallet', 'held'),
      this.redis.get(billingKeys.spendDay(orgId, dayKey())),
      this.redis.get(billingKeys.spendMonth(orgId, monthKey())),
    ]);
    return {
      mode: org.billingMode,
      status: org.status,
      ledgerMicros: ledger,
      liveMicros: bal[0] != null ? BigInt(bal[0]) : ledger,
      heldMicros: BigInt(bal[1] ?? '0'),
      creditLimitMicros: org.creditLimitMicros,
      todayMicros: BigInt(today ?? '0'),
      monthMicros: BigInt(month ?? '0'),
    };
  }

  withSystem<T>(reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withSystem(this.db, reason, fn);
  }
}
