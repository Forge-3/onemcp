import { createDb, postLedgerTx, withSystem } from '@onemcp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvoicingService } from '../src/workers/invoicing.service.js';
import { startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
beforeAll(async () => {
  stack = await startStack({ STRIPE_SECRET_KEY: '' });
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

describe('postpaid invoicing (OMCP-504)', () => {
  it('aggregates last month captures into one idempotent invoice', async () => {
    const orgId = await withSystem(db, 't', async (tx) => {
      const o = await tx.org.create({
        data: {
          name: 'Postpaid',
          slug: `pp-${Date.now()}`,
          billingMode: 'postpaid',
          creditLimitMicros: 100_000_000n,
        },
      });
      for (const [i, amount] of [1_500_000n, 2_500_000n].entries()) {
        await postLedgerTx(tx, {
          txKey: `capture:pp-${o.id}-${i}`,
          kind: 'capture',
          orgId: o.id,
          lines: [
            { orgId: o.id, type: 'receivable', amount: -amount },
            { orgId: null, type: 'revenue_markup', amount },
          ],
        });
      }
      return o.id;
    });
    const inv = stack.api.get(InvoicingService);
    const start = new Date(Date.UTC(2000, 0, 1));
    const end = new Date(Date.now() + 60_000);
    expect(await inv.invoicePeriod(start, end)).toBeGreaterThanOrEqual(1);
    await inv.invoicePeriod(start, end);
    const invoices = await withSystem(db, 't', (tx) => tx.invoice.findMany({ where: { orgId } }));
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      amountMicros: 4_000_000n,
      status: 'open',
      stripeInvoiceId: null,
    });
  });
});
