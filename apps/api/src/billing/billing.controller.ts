import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { Money } from '@onemcp/shared';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { DB } from '../infra/tokens.js';
import { LedgerService } from './ledger.service.js';
import { microsToCents, StripeService } from './stripe.service.js';

const TopUp = z.object({
  amountUsd: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'amount in USD, e.g. "10" or "25.50"')
    .transform((v) => Money.fromUsd(v))
    .refine(
      (m) => m >= Money.fromUsd('5') && m <= Money.fromUsd('10000'),
      'between $5 and $10,000',
    ),
});

const usd = (v: bigint) => Money.toUsdString(v);
const usdFine = (v: bigint) => Money.toUsdString(v, { minDecimals: 2 });

@Controller('v1/billing')
export class BillingController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(StripeService) private readonly stripe: StripeService,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
  ) {}

  @Get('balance')
  async balance(@Session() s: SessionClaims) {
    const b = await this.ledger.balance(s.orgId);
    return {
      mode: b.mode,
      status: b.status,
      balance: usdFine(b.liveMicros - b.heldMicros),
      ledgerBalance: usdFine(b.ledgerMicros),
      held: usdFine(b.heldMicros),
      creditLimit: b.mode === 'postpaid' ? usd(b.creditLimitMicros) : null,
      today: usdFine(b.todayMicros),
      month: usdFine(b.monthMicros),
      balanceMicros: (b.liveMicros - b.heldMicros).toString(),
      topupMode: this.stripe.client ? 'stripe' : this.cfg.BILLING_DEMO_TOPUP ? 'demo' : 'disabled',
    };
  }

  /** Prepaid top-up: Stripe Checkout (prod) or immediate demo credit (BILLING_DEMO_TOPUP, never in prod). */
  @Post('topups')
  @Roles('owner', 'admin', 'billing')
  async topup(@Session() s: SessionClaims, @Body() body: unknown) {
    const { amountUsd } = parseBody(TopUp, body);
    if (this.stripe.client) {
      const topup = await withSystem(this.db, 'topup create', (tx) =>
        tx.topUp.create({ data: { orgId: s.orgId, amountMicros: amountUsd, status: 'pending' } }),
      );
      const session = await this.stripe.client.checkout.sessions.create(
        {
          mode: 'payment',
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: microsToCents(amountUsd),
                product_data: { name: 'onemcp credits' },
              },
            },
          ],
          client_reference_id: s.orgId,
          metadata: { orgId: s.orgId, topupId: topup.id },
          payment_intent_data: { metadata: { orgId: s.orgId, topupId: topup.id } },
          success_url: `${this.cfg.WEB_PUBLIC_URL}/billing?topup=success`,
          cancel_url: `${this.cfg.WEB_PUBLIC_URL}/billing?topup=cancelled`,
        },
        { idempotencyKey: `topup:${topup.id}` },
      );
      await withSystem(this.db, 'topup attach session', (tx) =>
        tx.topUp.update({ where: { id: topup.id }, data: { stripeSessionId: session.id } }),
      );
      return { mode: 'stripe', url: session.url, topupId: topup.id };
    }
    if (!this.cfg.BILLING_DEMO_TOPUP)
      throw new ApiError(
        'NOT_CONFIGURED',
        'Payments are not configured (set STRIPE_SECRET_KEY or BILLING_DEMO_TOPUP=true for demos).',
      );
    const org = await withOrg(this.db, s.orgId, (tx) =>
      tx.org.findUniqueOrThrow({ where: { id: s.orgId } }),
    );
    const account = org.billingMode === 'postpaid' ? 'receivable' : 'wallet';
    const topup = await withSystem(this.db, 'demo topup', async (tx) => {
      const t = await tx.topUp.create({
        data: {
          orgId: s.orgId,
          amountMicros: amountUsd,
          status: 'completed',
          completedAt: new Date(),
        },
      });
      await this.ledger.moveFunds(tx, {
        orgId: s.orgId,
        txKey: `demo:topup:${t.id}`,
        kind: 'topup',
        amount: amountUsd,
        account,
        metadata: { demo: true },
      });
      await auditAction(tx, s, 'billing.topup_demo', t.id, { amountMicros: amountUsd.toString() });
      return t;
    });
    await this.ledger.mirror(s.orgId, `demo:topup:${topup.id}`, amountUsd);
    return { mode: 'demo', credited: usd(amountUsd), topupId: topup.id };
  }

  @Get('topups')
  async topups(@Session() s: SessionClaims) {
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.topUp.findMany({ where: { orgId: s.orgId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    );
    return rows.map((t) => ({
      id: t.id,
      amount: usd(t.amountMicros),
      status: t.status,
      createdAt: t.createdAt,
      completedAt: t.completedAt,
    }));
  }

  @Get('ledger')
  async entries(@Session() s: SessionClaims, @Query('limit') limitQ?: string) {
    const limit = Math.min(Math.max(Number(limitQ) || 50, 1), 500);
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.ledgerEntry.findMany({
        where: { orgId: s.orgId },
        include: {
          tx: { select: { kind: true, txKey: true, metadata: true } },
          account: { select: { type: true } },
        },
        orderBy: { id: 'desc' },
        take: limit,
      }),
    );
    return rows.map((e) => ({
      id: e.id.toString(),
      at: e.createdAt,
      kind: e.tx.kind,
      account: e.account.type,
      amount: usdFine(e.amountMicros),
      amountMicros: e.amountMicros.toString(),
      capability: (e.tx.metadata as { capabilityId?: string } | null)?.capabilityId ?? null,
    }));
  }

  @Get('invoices')
  async invoices(@Session() s: SessionClaims) {
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.invoice.findMany({ where: { orgId: s.orgId }, orderBy: { periodStart: 'desc' } }),
    );
    return rows.map((i) => ({
      id: i.id,
      periodStart: i.periodStart,
      periodEnd: i.periodEnd,
      amount: usd(i.amountMicros),
      status: i.status,
      stripeInvoiceId: i.stripeInvoiceId,
    }));
  }
}
