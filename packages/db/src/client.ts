import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/prisma/client.js';

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

export interface CreateDbOptions {
  url?: string;
  /** Pool size. */
  max?: number;
}

/** Create a Prisma client over the pg driver adapter. Apps connect as the non-owner role (RLS applies). */
export function createDb(opts: CreateDbOptions = {}): PrismaClient {
  const connectionString = opts.url ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const adapter = new PrismaPg({ connectionString, max: opts.max ?? 10 });
  return new PrismaClient({ adapter });
}

const TX_OPTS = { maxWait: 5_000, timeout: 15_000 } as const;

/**
 * Run `fn` in a transaction scoped to one tenant: `SET LOCAL app.org_id`. RLS policies only expose rows
 * of that org. The ONLY allowed way to run tenant queries (AGENTS.md §2).
 */
export async function withOrg<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!orgId || typeof orgId !== 'string') throw new Error('withOrg: orgId is required');
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
    return fn(tx);
  }, TX_OPTS);
}

/**
 * Cross-tenant system context (RLS bypass flag, transaction-local). Only for: API key lookup before the
 * org is known, ledger posting to global accounts, workers (outbox, sweeps, reconciliation), admin.
 * `reason` documents the call site and is required on purpose — grep for `withSystem(`.
 */
export async function withSystem<T>(db: Db, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!reason) throw new Error('withSystem: reason is required');
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.rls_bypass', 'on', true)`;
    return fn(tx);
  }, TX_OPTS);
}
