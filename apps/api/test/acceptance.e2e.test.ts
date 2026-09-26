/**
 * F5 acceptance (PLAN.md): top up $10 → 100 paid calls → balance, ledger and UsageEvents agree to the
 * micro-unit; chaos: a gateway "killed" between reserve and capture loses/duplicates nothing.
 */
import { createDb, getAccountBalance, withSystem } from '@onemcp/db';
import { STREAMS } from '@onemcp/shared';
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
import { WorkersService } from '../src/workers/workers.service.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;
let upstream: MockUpstream;
let workers: WorkersService;
const slug = randomSlug('mock');

async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const n = (await workers.billing.tick()) + (await workers.events.tick());
    if (n === 0) return;
  }
}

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
  await drain();
});

afterAll(async () => {
  await stack?.close();
  await upstream?.close();
  await db.$disconnect();
});

describe('F5 acceptance: $10 → 100 paid calls', () => {
  it('ledger, balance and usage agree to the micro-unit', async () => {
    const email = `acc-${Date.now()}@test.dev`;
    const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email,
      password: 'password123',
      orgName: 'Acceptance Co',
    });
    expect(signup.status).toBe(201);
    const token = signup.body.token as string;
    const orgId = signup.body.org.id as string;
    expect(
      (await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '10' }, token)).body
        .credited,
    ).toBe('$10.00');
    const key = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'acceptance' }, token))
      .body.key as string;

    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, key);
    for (let i = 0; i < 100; i++) {
      const r = await callTool(client, 'onemcp_call', { id: `${slug}.rpc.block` });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      expect(r.body.meta.cost).toBe('$0.0014');
    }
    expect((await callTool(client, 'onemcp_balance', {})).body.balance).toBe('$9.86');
    await client.close();

    await drain();
    const ledgerWallet = await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
    expect(ledgerWallet).toBe(9_860_000n);
    const usage = await withSystem(db, 't', (tx) =>
      tx.usageEvent.aggregate({ where: { orgId }, _sum: { costMicros: true }, _count: true }),
    );
    expect(usage._count).toBe(100);
    expect(usage._sum.costMicros).toBe(140_000n);
    const captures = await withSystem(db, 't', (tx) =>
      tx.ledgerTransaction.count({ where: { orgId, kind: 'capture' } }),
    );
    expect(captures).toBe(100);
    const resv = await withSystem(db, 't', (tx) =>
      tx.reservation.groupBy({ by: ['status'], where: { orgId }, _count: true }),
    );
    expect(resv).toEqual([{ status: 'captured', _count: 100 }]);
    const revenue = await withSystem(
      db,
      't',
      (tx) =>
        tx.$queryRaw<
          { s: bigint }[]
        >`SELECT coalesce(sum(e."amountMicros"),0)::bigint s FROM "LedgerEntry" e JOIN "LedgerTransaction" t ON t.id = e."txId" JOIN "LedgerAccount" a ON a.id = e."accountId" WHERE t."orgId" = ${orgId} AND t.kind = 'capture' AND a.type = 'revenue_markup'`,
    );
    expect(revenue[0]?.s).toBe(40_000n); // (300 markup + 100 fee) × 100
    const api = await http(stack.apiUrl, 'GET', '/v1/billing/balance', undefined, token);
    expect(api.body).toMatchObject({ balance: '$9.86', ledgerBalance: '$9.86', held: '$0.00' });
    const usageApi = await http(stack.apiUrl, 'GET', '/v1/usage?days=1', undefined, token);
    expect(usageApi.body.totals).toEqual({ calls: 100, errors: 0, cost: '$0.14' });
    expect((await workers.reconcile()).mismatches).toBe(0);
  });
});

describe('chaos (OMCP-502)', () => {
  it('gateway killed after reserve: sweep releases the hold, nothing is charged', async () => {
    const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `chaos-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Chaos',
    });
    const token = signup.body.token as string;
    const orgId = signup.body.org.id as string;
    await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, token);
    const budget = stack.gateway.get(BudgetService);
    const org = await stack.gateway.get(OrgService).get(orgId);
    const ctx = {
      orgId,
      keyId: null,
      userId: null,
      scopes: ['*'],
      authKind: 'dev' as const,
      correlationId: 'chaos',
    };
    await budget.reserve(
      ctx,
      org,
      { daily: null, monthly: null },
      1_000_000n,
      `${slug}.rpc.block`,
      null,
    );
    expect((await budget.balance(org, null)).held).toBe(1_000_000n);
    // … process dies here: no capture, no release.
    const released = await workers.sweepExpired(Date.now() + 10 * 60_000);
    expect(released).toBeGreaterThanOrEqual(1);
    expect((await budget.balance(org, null)).held).toBe(0n);
    await drain();
    const resv = await withSystem(db, 't', (tx) => tx.reservation.findMany({ where: { orgId } }));
    expect(resv.map((r) => r.status)).toEqual(['expired']);
    expect(await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'))).toBe(
      5_000_000n,
    );
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/billing/balance', undefined, token)).body.balance,
    ).toBe('$5.00');
  });

  it('worker killed after posting but before ACK: redelivery does not double-charge', async () => {
    const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `chaos2-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Chaos2',
    });
    const orgId = signup.body.org.id as string;
    await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, signup.body.token);
    const key = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'k' }, signup.body.token))
      .body.key as string;
    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, key);
    await callTool(client, 'onemcp_call', { id: `${slug}.rpc.block` });
    await client.close();
    const redis = (stack.api as unknown as { get: (t: symbol) => import('ioredis').Redis }).get(
      (await import('../src/infra/tokens.js')).REDIS,
    );
    const entries = await redis.xrevrange(STREAMS.billing, '+', '-', 'COUNT', 20);
    const capture = entries
      .map(([id, f]) => ({ id, event: JSON.parse(f[1]!) }))
      .find((e) => e.event.type === 'capture' && e.event.orgId === orgId)!;
    const msg = { id: capture.id, event: capture.event, deliveries: 1 };
    await workers.handleBilling([msg]); // first delivery (then "crash" before XACK)
    await workers.handleBilling([msg]); // redelivery
    await drain();
    expect(
      await withSystem(db, 't', (tx) =>
        tx.ledgerTransaction.count({ where: { orgId, kind: 'capture' } }),
      ),
    ).toBe(1);
    expect(await withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'))).toBe(
      5_000_000n - 1400n,
    );
  });
});
