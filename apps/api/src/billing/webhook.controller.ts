import { Controller, Headers, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { withSystem, type Db, type Tx } from '@onemcp/db';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type Stripe from 'stripe';
import { auditAction } from '../audit/audit.js';
import { Public } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { DB, LOGGER } from '../infra/tokens.js';
import { LedgerService } from './ledger.service.js';
import { centsToMicros, StripeService } from './stripe.service.js';

type Mirror = { orgId: string; txKey: string; delta: bigint };

/**
 * Stripe webhooks: signature verified on the raw body, idempotent by `event.id` (ProcessedStripeEvent in
 * the same transaction as the ledger post), 2xx only after commit.
 */
@Controller('webhooks')
export class StripeWebhookController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(StripeService) private readonly stripe: StripeService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  @Public()
  @Post('stripe')
  @HttpCode(200)
  async handle(
    @Req() req: FastifyRequest & { rawBody?: Buffer },
    @Headers('stripe-signature') sig?: string,
  ) {
    if (!this.stripe.webhookSecret)
      throw new ApiError('NOT_CONFIGURED', 'Stripe webhook secret not configured.');
    if (!sig || !req.rawBody) throw new ApiError('BAD_REQUEST', 'Missing signature.');
    let event: Stripe.Event;
    try {
      event = this.stripe.constructEvent(req.rawBody, sig);
    } catch {
      throw new ApiError('BAD_REQUEST', 'Invalid signature.');
    }
    const mirrors: Mirror[] = [];
    const processed = await withSystem(this.db, 'stripe webhook', async (tx) => {
      const inserted = await tx.$executeRaw`
        INSERT INTO "ProcessedStripeEvent" ("id", "type", "processedAt") VALUES (${event.id}, ${event.type}, now())
        ON CONFLICT ("id") DO NOTHING`;
      if (inserted === 0) return false;
      await this.apply(tx, event, mirrors);
      return true;
    });
    for (const m of mirrors) await this.ledger.mirror(m.orgId, m.txKey, m.delta);
    this.log.info({ eventId: event.id, type: event.type, duplicate: !processed }, 'stripe webhook');
    return { received: true, duplicate: !processed };
  }

  private async orgAccount(tx: Tx, orgId: string): Promise<'wallet' | 'receivable'> {
    const org = await tx.org.findUniqueOrThrow({ where: { id: orgId } });
    return org.billingMode === 'postpaid' ? 'receivable' : 'wallet';
  }

  private async topupByPaymentIntent(tx: Tx, pi: string | Stripe.PaymentIntent | null) {
    const id = typeof pi === 'string' ? pi : pi?.id;
    return id ? tx.topUp.findUnique({ where: { stripePaymentIntentId: id } }) : null;
  }

  private async apply(tx: Tx, event: Stripe.Event, mirrors: Mirror[]): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = event.data.object;
        if (s.payment_status !== 'paid') return;
        const topup = s.metadata?.topupId
          ? await tx.topUp.findUnique({ where: { id: s.metadata.topupId } })
          : await tx.topUp.findUnique({ where: { stripeSessionId: s.id } });
        if (!topup) {
          this.log.warn({ session: s.id }, 'checkout for unknown top-up');
          return;
        }
        const amount = centsToMicros(s.amount_total ?? 0);
        const txKey = `stripe:topup:${s.id}`;
        await this.ledger.moveFunds(tx, {
          orgId: topup.orgId,
          txKey,
          kind: 'topup',
          amount,
          account: await this.orgAccount(tx, topup.orgId),
          metadata: { stripeSession: s.id },
        });
        await tx.topUp.update({
          where: { id: topup.id },
          data: {
            status: 'completed',
            completedAt: new Date(),
            stripeSessionId: s.id,
            stripePaymentIntentId:
              typeof s.payment_intent === 'string'
                ? s.payment_intent
                : (s.payment_intent?.id ?? null),
          },
        });
        await auditAction(tx, null, 'billing.topup_completed', topup.id, {
          amountMicros: amount.toString(),
          stripeEvent: event.id,
        });
        mirrors.push({ orgId: topup.orgId, txKey, delta: amount });
        return;
      }
      case 'charge.refunded': {
        const c = event.data.object;
        const topup = await this.topupByPaymentIntent(tx, c.payment_intent);
        if (!topup) return;
        // Cumulative amount_refunded → one ledger tx per distinct cumulative value (idempotent).
        const already = await tx.ledgerTransaction.findMany({
          where: {
            orgId: topup.orgId,
            kind: 'refund',
            txKey: { startsWith: `stripe:refund:${c.id}:` },
          },
        });
        const prev = already.reduce((max, t) => Math.max(max, Number(t.txKey.split(':').pop())), 0);
        const delta = c.amount_refunded - prev;
        if (delta <= 0) return;
        const amount = centsToMicros(delta);
        const txKey = `stripe:refund:${c.id}:${c.amount_refunded}`;
        await this.ledger.moveFunds(tx, {
          orgId: topup.orgId,
          txKey,
          kind: 'refund',
          amount: -amount,
          account: await this.orgAccount(tx, topup.orgId),
          metadata: { charge: c.id },
        });
        if (c.refunded)
          await tx.topUp.update({ where: { id: topup.id }, data: { status: 'refunded' } });
        await auditAction(tx, null, 'billing.refund', topup.id, {
          amountMicros: amount.toString(),
          stripeEvent: event.id,
        });
        mirrors.push({ orgId: topup.orgId, txKey, delta: -amount });
        return;
      }
      case 'charge.dispute.created': {
        const d = event.data.object;
        const topup = await this.topupByPaymentIntent(tx, d.payment_intent);
        if (!topup) return;
        const amount = centsToMicros(d.amount);
        const txKey = `stripe:dispute:${d.id}`;
        await this.ledger.moveFunds(tx, {
          orgId: topup.orgId,
          txKey,
          kind: 'dispute',
          amount: -amount,
          account: await this.orgAccount(tx, topup.orgId),
          metadata: { dispute: d.id },
        });
        await tx.org.update({ where: { id: topup.orgId }, data: { status: 'restricted' } });
        await auditAction(tx, null, 'billing.dispute', topup.id, {
          amountMicros: amount.toString(),
          stripeEvent: event.id,
        });
        mirrors.push({ orgId: topup.orgId, txKey, delta: -amount });
        return;
      }
      case 'invoice.paid': {
        const inv = event.data.object;
        const row = inv.id
          ? await tx.invoice.findUnique({ where: { stripeInvoiceId: inv.id } })
          : null;
        if (!row) return;
        const amount = centsToMicros(inv.amount_paid);
        const txKey = `stripe:invoice:${inv.id}`;
        await this.ledger.moveFunds(tx, {
          orgId: row.orgId,
          txKey,
          kind: 'invoice_paid',
          amount,
          account: 'receivable',
          metadata: { invoice: inv.id },
        });
        await tx.invoice.update({
          where: { id: row.id },
          data: { status: 'paid', paidAt: new Date() },
        });
        await auditAction(tx, null, 'billing.invoice_paid', row.id, {
          amountMicros: amount.toString(),
          stripeEvent: event.id,
        });
        mirrors.push({ orgId: row.orgId, txKey, delta: amount });
        return;
      }
      default:
        return;
    }
  }
}
