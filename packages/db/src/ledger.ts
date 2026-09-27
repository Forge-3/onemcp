import { randomUUID } from 'node:crypto';
import type { LedgerAccountType } from '@onemcp/shared';
import { Prisma } from './generated/prisma/client.js';
import type { Tx } from './client.js';

export interface LedgerLine {
  orgId: string | null;
  type: LedgerAccountType;
  amount: bigint;
}

export interface PostInput {
  txKey: string;
  kind: string;
  orgId: string | null;
  lines: LedgerLine[];
  metadata?: Record<string, unknown>;
}

export class LedgerInvariantError extends Error {}

const ORG_TYPES = new Set(['wallet', 'reserve', 'receivable']);

/** Get or create a ledger account. Must run inside withSystem (global accounts have orgId NULL). */
export async function ensureAccount(
  tx: Tx,
  orgId: string | null,
  type: LedgerAccountType,
): Promise<string> {
  if (ORG_TYPES.has(type) !== (orgId !== null)) {
    throw new LedgerInvariantError(
      `Account type ${type} ${orgId ? 'cannot' : 'must'} belong to an org`,
    );
  }
  const id = `la_${randomUUID()}`;
  await tx.$executeRaw`
    INSERT INTO "LedgerAccount" ("id", "orgId", "type", "currency", "createdAt")
    VALUES (${id}, ${orgId}, ${type}, 'USD', now())
    ON CONFLICT ("orgId", "type") DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "LedgerAccount" WHERE "orgId" IS NOT DISTINCT FROM ${orgId} AND "type" = ${type}`;
  const row = rows[0];
  if (!row) throw new LedgerInvariantError('Ledger account not found after upsert');
  return row.id;
}

/**
 * Post a balanced double-entry transaction. Idempotent by `txKey`: a repeated post returns
 * `{ created: false }` and writes nothing. Σ amount must be 0 (also enforced by a deferred DB trigger).
 */
export async function postLedgerTx(
  tx: Tx,
  input: PostInput,
): Promise<{ txId: string; created: boolean }> {
  if (input.lines.length < 2)
    throw new LedgerInvariantError('A transaction needs at least 2 entries');
  let sum = 0n;
  for (const l of input.lines) {
    if (typeof l.amount !== 'bigint')
      throw new LedgerInvariantError('Amounts must be bigint micros');
    sum += l.amount;
  }
  if (sum !== 0n)
    throw new LedgerInvariantError(`Unbalanced transaction ${input.txKey}: sum=${sum}`);

  const txId = `ltx_${randomUUID()}`;
  const metadata = input.metadata ? JSON.stringify(input.metadata) : null;
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "LedgerTransaction" ("id", "txKey", "kind", "orgId", "metadata", "createdAt")
    VALUES (${txId}, ${input.txKey}, ${input.kind}, ${input.orgId}, ${metadata}::jsonb, now())
    ON CONFLICT ("txKey") DO NOTHING
    RETURNING "id"`;
  if (inserted.length === 0) {
    const existing = await tx.ledgerTransaction.findUniqueOrThrow({
      where: { txKey: input.txKey },
    });
    return { txId: existing.id, created: false };
  }

  const data: Prisma.LedgerEntryCreateManyInput[] = [];
  for (const l of input.lines) {
    if (l.amount === 0n) continue;
    const accountId = await ensureAccount(tx, l.orgId, l.type);
    data.push({ txId, accountId, orgId: l.orgId, amountMicros: l.amount });
  }
  if (data.length < 2)
    throw new LedgerInvariantError('A transaction needs at least 2 non-zero entries');
  await tx.ledgerEntry.createMany({ data });
  return { txId, created: true };
}

/** Balance of one account = Σ entries (the ledger is the source of truth, not a column). */
export async function getAccountBalance(
  tx: Tx,
  orgId: string | null,
  type: LedgerAccountType,
): Promise<bigint> {
  const rows = await tx.$queryRaw<{ total: bigint | null }[]>`
    SELECT coalesce(sum(e."amountMicros"), 0)::bigint AS total
    FROM "LedgerEntry" e JOIN "LedgerAccount" a ON a."id" = e."accountId"
    WHERE a."orgId" IS NOT DISTINCT FROM ${orgId} AND a."type" = ${type}`;
  return rows[0]?.total ?? 0n;
}

/**
 * Spendable funds of an org: prepaid → wallet balance; postpaid → creditLimit + wallet (wallet goes
 * negative as receivable grows). Returned as the "wallet" figure mirrored in Redis.
 */
export async function getOrgWalletMicros(tx: Tx, orgId: string): Promise<bigint> {
  return getAccountBalance(tx, orgId, 'wallet');
}

export { Prisma };
