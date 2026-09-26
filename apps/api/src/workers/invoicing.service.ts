import { Inject, Injectable } from '@nestjs/common';
import { withSystem, type Db } from '@onemcp/db';
import type { Logger } from 'pino';
import { microsToCents, StripeService } from '../billing/stripe.service.js';
import { DB, LOGGER } from '../infra/tokens.js';

/** Postpaid: at the start of a month, aggregate last month's captures into an Invoice (+ Stripe Invoice). */
@Injectable()
export class InvoicingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(StripeService) private readonly stripe: StripeService,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async runMonthly(now = new Date()): Promise<number> {
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return this.invoicePeriod(periodStart, periodEnd);
  }

  /** Idempotent per (org, periodStart). Amount = Σ receivable debits from captures in the period. */
  async invoicePeriod(periodStart: Date, periodEnd: Date): Promise<number> {
    const orgs = await withSystem(this.db, 'invoicing: postpaid orgs', (tx) =>
      tx.org.findMany({ where: { billingMode: 'postpaid' } }),
    );
    let created = 0;
    for (const org of orgs) {
      const exists = await withSystem(this.db, 'invoicing: existing', (tx) =>
        tx.invoice.findUnique({ where: { orgId_periodStart: { orgId: org.id, periodStart } } }),
      );
      if (exists) continue;
      const rows = await withSystem(
        this.db,
        'invoicing: aggregate',
        (tx) =>
          tx.$queryRaw<{ total: bigint | null }[]>`
          SELECT coalesce(-sum(e."amountMicros"), 0)::bigint AS total
          FROM "LedgerEntry" e
          JOIN "LedgerAccount" a ON a."id" = e."accountId"
          JOIN "LedgerTransaction" t ON t."id" = e."txId"
          WHERE a."orgId" = ${org.id} AND a."type" = 'receivable' AND t."kind" = 'capture'
            AND e."createdAt" >= ${periodStart} AND e."createdAt" < ${periodEnd}`,
      );
      const amount = rows[0]?.total ?? 0n;
      if (amount <= 0n) continue;
      let stripeInvoiceId: string | null = null;
      if (this.stripe.client) {
        let customer = org.stripeCustomerId;
        if (!customer) {
          customer = (
            await this.stripe.client.customers.create(
              { name: org.name, metadata: { orgId: org.id } },
              { idempotencyKey: `customer:${org.id}` },
            )
          ).id;
          await withSystem(this.db, 'invoicing: customer id', (tx) =>
            tx.org.update({ where: { id: org.id }, data: { stripeCustomerId: customer } }),
          );
        }
        const key = `invoice:${org.id}:${periodStart.toISOString()}`;
        const inv = await this.stripe.client.invoices.create(
          {
            customer,
            collection_method: 'send_invoice',
            days_until_due: 14,
            metadata: { orgId: org.id },
          },
          { idempotencyKey: key },
        );
        await this.stripe.client.invoiceItems.create(
          {
            customer,
            invoice: inv.id!,
            amount: microsToCents(amount),
            currency: 'usd',
            description: `onemcp usage ${periodStart.toISOString().slice(0, 7)}`,
          },
          { idempotencyKey: `${key}:item` },
        );
        await this.stripe.client.invoices.finalizeInvoice(inv.id!);
        stripeInvoiceId = inv.id ?? null;
      }
      await withSystem(this.db, 'invoicing: create', (tx) =>
        tx.invoice.create({
          data: {
            orgId: org.id,
            periodStart,
            periodEnd,
            amountMicros: amount,
            status: 'open',
            stripeInvoiceId,
          },
        }),
      );
      created++;
      this.log.info(
        { orgId: org.id, amount: amount.toString(), stripeInvoiceId },
        'invoice created',
      );
    }
    return created;
  }
}
