import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getAccountBalance,
  LedgerInvariantError,
  postLedgerTx,
  withOrg,
  withSystem,
} from '../src/index.js';
import { appDb, createOrg } from './helpers.js';

const db = appDb();
let orgId: string;

beforeAll(async () => {
  orgId = await createOrg(db, 'Ledger');
});
afterAll(() => db.$disconnect());

const topup = (txKey: string, amount: bigint) =>
  withSystem(db, 'test', (tx) =>
    postLedgerTx(tx, {
      txKey,
      kind: 'topup',
      orgId,
      lines: [
        { orgId: null, type: 'stripe_clearing', amount: -amount },
        { orgId, type: 'wallet', amount },
      ],
    }),
  );

describe('ledger (OMCP-501)', () => {
  it('posts balanced transactions and computes balances from entries', async () => {
    const before = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    await topup(`t-${randomUUID()}`, 10_000_000n);
    const after = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    expect(after - before).toBe(10_000_000n);
  });

  it('is idempotent by txKey (double webhook delivery)', async () => {
    const key = `t-${randomUUID()}`;
    const before = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    const r1 = await topup(key, 5_000_000n);
    const r2 = await topup(key, 5_000_000n);
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    expect(r2.txId).toBe(r1.txId);
    const after = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    expect(after - before).toBe(5_000_000n);
  });

  it('is idempotent under concurrent posts of the same txKey (race)', async () => {
    const key = `t-${randomUUID()}`;
    const before = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => topup(key, 1_000_000n)),
    );
    const created = results.filter((r) => r.status === 'fulfilled' && r.value.created).length;
    expect(created).toBe(1);
    const after = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    expect(after - before).toBe(1_000_000n);
  });

  it('rejects unbalanced transactions in code', async () => {
    await expect(
      withSystem(db, 't', (tx) =>
        postLedgerTx(tx, {
          txKey: `t-${randomUUID()}`,
          kind: 'bad',
          orgId,
          lines: [
            { orgId: null, type: 'stripe_clearing', amount: -1n },
            { orgId, type: 'wallet', amount: 2n },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(LedgerInvariantError);
  });

  it('rejects unbalanced transactions in the database (deferred trigger)', async () => {
    await expect(
      withSystem(db, 't', async (tx) => {
        const accountId = (
          await tx.ledgerAccount.findFirstOrThrow({ where: { orgId, type: 'wallet' } })
        ).id;
        const t = await tx.ledgerTransaction.create({
          data: { txKey: `raw-${randomUUID()}`, kind: 'raw', orgId },
        });
        await tx.ledgerEntry.create({ data: { txId: t.id, accountId, orgId, amountMicros: 999n } });
      }),
    ).rejects.toThrow(/unbalanced/);
  });

  it('forbids UPDATE and DELETE on entries (append-only)', async () => {
    await expect(
      withSystem(
        db,
        't',
        (tx) =>
          tx.$executeRaw`UPDATE "LedgerEntry" SET "amountMicros" = 0 WHERE "orgId" = ${orgId}`,
      ),
    ).rejects.toThrow();
    await expect(
      withSystem(
        db,
        't',
        (tx) => tx.$executeRaw`DELETE FROM "LedgerEntry" WHERE "orgId" = ${orgId}`,
      ),
    ).rejects.toThrow();
  });

  it('keeps tenant ledger private', async () => {
    const other = await createOrg(db, 'Other');
    const visible = await withOrg(db, other, (tx) => tx.ledgerEntry.count({ where: { orgId } }));
    expect(visible).toBe(0);
  });

  it('property: any balanced set of lines keeps Σ(all entries of the tx) = 0', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.bigInt({ min: 1n, max: 10_000_000n }), { minLength: 1, maxLength: 4 }),
        async (amounts) => {
          const total = amounts.reduce((a, b) => a + b, 0n);
          const key = `p-${randomUUID()}`;
          await withSystem(db, 't', (tx) =>
            postLedgerTx(tx, {
              txKey: key,
              kind: 'capture',
              orgId,
              lines: [
                { orgId, type: 'wallet', amount: -total },
                ...amounts.map(
                  (a, i) =>
                    ({
                      orgId: null,
                      type: i % 2 ? 'upstream_cost' : 'revenue_markup',
                      amount: a,
                    }) as const,
                ),
              ],
            }),
          );
          const sum = await withSystem(
            db,
            't',
            (tx) =>
              tx.$queryRaw<
                { s: bigint }[]
              >`SELECT coalesce(sum(e."amountMicros"),0)::bigint s FROM "LedgerEntry" e JOIN "LedgerTransaction" t ON t.id = e."txId" WHERE t."txKey" = ${key}`,
          );
          expect(sum[0]?.s).toBe(0n);
        },
      ),
      { numRuns: 15 },
    );
  });
});
