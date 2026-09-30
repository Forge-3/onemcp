/**
 * OMCP-1004 (ADR-0007): what happens to billing when Redis loses its data while the gateway keeps running.
 * The ledger in Postgres is the truth; Redis is a mirror plus the outbox. Each test wipes Redis (FLUSHDB) at a
 * different point of a call's life and checks the ledger and the mirror afterwards.
 */
import { createDb, getAccountBalance, withSystem } from '@onemcp/db';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BudgetService } from '../../gateway/src/billing/budget.service.js';
import { OrgService } from '../../gateway/src/policy/org.service.js';
import {
  callTool,
  mcpClient,
  mockManifest,
  publishTestManifest,
  randomSlug,
  resetTestCatalog,
  startMockUpstream,
  type MockUpstream,
} from '../../gateway/test/helpers.js';
import { LUA_REPAIR_WALLET } from '@onemcp/shared';
import { REDIS } from '../src/infra/tokens.js';
import { WorkersService } from '../src/workers/workers.service.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;
let upstream: MockUpstream;
let workers: WorkersService;
let redis: Redis;
const slug = randomSlug('mock');
const COST = 1_400n; // one paid `rpc.block` call: $0.0014
const TOPUP = 5_000_000n;

async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++)
    if ((await workers.billing.tick()) + (await workers.events.tick()) === 0) return;
}

async function newOrg(name: string) {
  const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `${name}-${Date.now()}@test.dev`,
    password: 'password123',
    orgName: name,
  });
  await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, s.body.token);
  const key = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'k' }, s.body.token)).body
    .key as string;
  return { orgId: s.body.org.id as string, token: s.body.token as string, key };
}

const ledger = (orgId: string) =>
  withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
const callsOk = async (key: string, n: number) => {
  const client = await mcpClient(`${stack.gatewayUrl}/mcp`, key);
  try {
    for (let i = 0; i < n; i++) {
      const r = await callTool(client, 'onemcp_call', { id: `${slug}.rpc.block` });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
    }
  } finally {
    await client.close();
  }
};
const redisWallet = async (orgId: string) =>
  BigInt((await redis.hget(`omcp:bal:{${orgId}}`, 'wallet')) ?? 'NaN');

beforeAll(async () => {
  upstream = await startMockUpstream();
  stack = await startStack({
    BILLING_DEMO_TOPUP: 'true',
    EGRESS_ALLOW_HTTP: 'true',
    EGRESS_ALLOW_PRIVATE: `localhost:${upstream.port}`,
  });
  await resetTestCatalog(db);
  await publishTestManifest(db, mockManifest(slug, upstream.port));
  await stack.gateway
    .get(await import('../../gateway/src/catalog/catalog.service.js').then((m) => m.CatalogService))
    .reload();
  workers = stack.api.get(WorkersService);
  redis = (stack.api as unknown as { get: (t: symbol) => Redis }).get(REDIS);
  await drain();
});
afterAll(async () => {
  await stack?.close();
  await upstream?.close();
  await db.$disconnect();
});

describe('Redis loses everything (OMCP-1004)', () => {
  it('between calls: the next call rebuilds the mirror from the ledger and billing stays exact', async () => {
    const o = await newOrg('loss-between');
    await callsOk(o.key, 5);
    await drain();
    expect(await ledger(o.orgId)).toBe(TOPUP - 5n * COST);

    await redis.flushdb(); // total loss: balances, reservations, streams, consumer groups

    await callsOk(o.key, 5); // must not fail: NOINIT → re-init from the ledger → retry
    await drain();
    expect(await ledger(o.orgId)).toBe(TOPUP - 10n * COST);
    expect(await redisWallet(o.orgId)).toBe(TOPUP - 10n * COST);
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/billing/balance', undefined, o.token)).body.balance,
    ).toBe('$4.986');
  });

  it('a call that reserved before the loss and captures after it is charged exactly once', async () => {
    const o = await newOrg('loss-inflight');
    const budget = stack.gateway.get(BudgetService);
    const org = await stack.gateway.get(OrgService).get(o.orgId);
    const ctx = {
      orgId: o.orgId,
      keyId: null,
      userId: null,
      scopes: ['*'],
      authKind: 'dev' as const,
      correlationId: 'inflight',
    };
    const resv = await budget.reserve(
      ctx,
      org,
      { daily: null, monthly: null },
      2_000n,
      `${slug}.rpc.block`,
      null,
    );

    await redis.flushdb(); // the reservation and the balance vanish while the call is in flight

    const r = await budget.capture(
      resv,
      { total: COST, upstream: 1000n, markup: 300n, providerSlug: slug },
      'prepaid',
    );
    expect(['OK', 'LATE']).toContain(r);
    await drain();
    expect(
      await withSystem(db, 't', (tx) =>
        tx.ledgerTransaction.count({ where: { orgId: o.orgId, kind: 'capture' } }),
      ),
    ).toBe(1);
    expect(await ledger(o.orgId)).toBe(TOPUP - COST);

    // The next call rebuilds the mirror; afterwards mirror and ledger agree to the micro-unit.
    await callsOk(o.key, 1);
    await drain();
    expect(await ledger(o.orgId)).toBe(TOPUP - 2n * COST);
    expect(await redisWallet(o.orgId)).toBe(TOPUP - 2n * COST);
  });

  it('the mirror is rebuilt while a capture is still unposted: reconciliation notices and repairs it', async () => {
    const o = await newOrg('loss-unposted');
    const budget = stack.gateway.get(BudgetService);
    const org = await stack.gateway.get(OrgService).get(o.orgId);
    const ctx = {
      orgId: o.orgId,
      keyId: null,
      userId: null,
      scopes: ['*'],
      authKind: 'dev' as const,
      correlationId: 'unposted',
    };
    const resv = await budget.reserve(
      ctx,
      org,
      { daily: null, monthly: null },
      2_000n,
      `${slug}.rpc.block`,
      null,
    );
    await redis.flushdb();
    await budget.capture(
      resv,
      { total: COST, upstream: 1000n, markup: 300n, providerSlug: slug },
      'prepaid',
    );
    // The capture event sits in the (new) stream, not yet in the ledger, and a call rebuilds the mirror
    // from that stale ledger before the worker runs: the mirror is now too high by one call.
    await callsOk(o.key, 1);
    await drain();
    const truth = TOPUP - 2n * COST;
    expect(await ledger(o.orgId)).toBe(truth);
    const drifted = await redisWallet(o.orgId);

    // Two reconciliation rounds: the first records the suspect mismatch, the second (same values) repairs it.
    await workers.reconcile();
    await workers.reconcile();
    expect(drifted).toBeGreaterThanOrEqual(truth); // never below: the customer is not overcharged
    expect(await redisWallet(o.orgId)).toBe(truth);
  });
});

describe('reconciliation repair is guarded (OMCP-1004)', () => {
  const key = (orgId: string) => `omcp:bal:{${orgId}}`;
  async function drifted(name: string, by = 777n) {
    const o = await newOrg(name);
    await callsOk(o.key, 1);
    await drain();
    const truth = await ledger(o.orgId);
    await redis.hset(key(o.orgId), 'wallet', (truth + by).toString());
    return { ...o, truth };
  }
  const repairAudits = (orgId: string) =>
    withSystem(db, 't', (tx) =>
      tx.auditEvent.findMany({ where: { orgId, action: 'billing.mirror_repaired' } }),
    );

  it('a single mismatch only alerts; the same one on the next run repairs it, once', async () => {
    const o = await drifted('repair-twice');
    await workers.reconcile();
    expect(await redisWallet(o.orgId)).toBe(o.truth + 777n); // not touched yet
    expect(await repairAudits(o.orgId)).toHaveLength(0);

    await workers.reconcile();
    expect(await redisWallet(o.orgId)).toBe(o.truth);
    const audits = await repairAudits(o.orgId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toEqual({
      redis: (o.truth + 777n).toString(),
      ledger: o.truth.toString(),
    });

    await workers.reconcile(); // idempotent: nothing left to repair
    expect(await redisWallet(o.orgId)).toBe(o.truth);
    expect(await repairAudits(o.orgId)).toHaveLength(1);
  });

  it('a mismatch that changes between runs is not repaired (it may be live traffic)', async () => {
    const o = await drifted('repair-changing');
    await workers.reconcile(); // suspect: truth+777
    await redis.hset(key(o.orgId), 'wallet', (o.truth + 999n).toString()); // a different value now
    await workers.reconcile();
    expect(await redisWallet(o.orgId)).toBe(o.truth + 999n);
    expect(await repairAudits(o.orgId)).toHaveLength(0);
    await workers.reconcile(); // same value twice in a row: now it is repaired
    expect(await redisWallet(o.orgId)).toBe(o.truth);
  });

  it('never overwrites a balance that changed after it was observed (compare-and-set)', async () => {
    const o = await drifted('repair-cas');
    const observed = (o.truth + 777n).toString();
    await redis.hset(key(o.orgId), 'wallet', (o.truth + 5n).toString()); // a capture landed meanwhile
    const done = await redis.eval(LUA_REPAIR_WALLET, 1, key(o.orgId), observed, o.truth.toString());
    expect(done).toBe(0);
    expect(await redisWallet(o.orgId)).toBe(o.truth + 5n);
    // Nothing to repair on a balance that vanished either.
    await redis.del(key(o.orgId));
    expect(await redis.eval(LUA_REPAIR_WALLET, 1, key(o.orgId), observed, o.truth.toString())).toBe(
      0,
    );
    expect(await redis.exists(key(o.orgId))).toBe(0);
  });

  it('repairs in both directions: a mirror that is too LOW would wrongly block the customer', async () => {
    const o = await drifted('repair-low', -800n);
    await workers.reconcile();
    await workers.reconcile();
    expect(await redisWallet(o.orgId)).toBe(o.truth);
  });
});
