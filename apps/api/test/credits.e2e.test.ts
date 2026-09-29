import { createDb, getAccountBalance, withSystem } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, startStack, type Stack } from './helpers.js';

/** Operator credit grants (OMCP-1107) 💰: authz, validation, idempotency, races, ledger + audit. */
const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
let admin: string;
let member: string;
let orgId: string;

beforeAll(async () => {
  stack = await startStack();
  const email = `grant-op-${Date.now()}@test.dev`;
  const pw = await hashPassword('password123');
  await withSystem(db, 't', async (tx) => {
    const u = await tx.user.create({ data: { email, passwordHash: pw, isPlatformAdmin: true } });
    const o = await tx.org.create({ data: { name: 'Operator', slug: `grant-op-${Date.now()}` } });
    await tx.membership.create({ data: { orgId: o.id, userId: u.id, role: 'owner' } });
  });
  admin = (await http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password: 'password123' }))
    .body.token;
  const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `grant-m-${Date.now()}@test.dev`,
    password: 'password123',
    orgName: 'Pilot Customer',
  });
  member = signup.body.token;
  orgId = signup.body.org.id;
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

const grant = (body: Record<string, unknown>, token = admin, org = orgId) =>
  http(stack.apiUrl, 'POST', `/v1/admin/orgs/${org}/credits`, body, token);
const wallet = () => withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));
const key = () => `pilot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe('operator credit grants', () => {
  it('is platform-admin only', async () => {
    const r = await grant({ amountUsd: '50', reason: 'pilot', idempotencyKey: key() }, member);
    expect(r.status).toBe(403);
    expect(await wallet()).toBe(0n);
  });

  it('credits the wallet through the ledger and audits it on the target org', async () => {
    const r = await grant({ amountUsd: '50', reason: 'Pilot Q4', idempotencyKey: key() });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ credited: '$50.00', duplicate: false, balance: '$50.00' });
    expect(await wallet()).toBe(50_000_000n);

    const bal = await http(stack.apiUrl, 'GET', '/v1/billing/balance', undefined, member);
    expect(bal.body.balanceMicros).toBe('50000000');

    const ev = await withSystem(db, 't', (tx) =>
      tx.auditEvent.findFirst({
        where: { orgId, action: 'billing.credit_granted' },
        orderBy: { seq: 'desc' },
      }),
    );
    expect(ev?.payload).toMatchObject({ amountMicros: '50000000', reason: 'Pilot Q4' });
    const t = await withSystem(db, 't', (tx) =>
      tx.ledgerTransaction.findFirst({
        where: { orgId, kind: 'credit_grant' },
        include: { entries: { include: { account: true } } },
      }),
    );
    const lines = t!.entries.map((e) => [e.account.type, e.amountMicros]);
    expect(lines).toEqual(
      expect.arrayContaining([
        ['promo_credit', -50_000_000n],
        ['wallet', 50_000_000n],
      ]),
    );
  });

  it('never credits twice for the same idempotency key, also under concurrency', async () => {
    const before = await wallet();
    const k = key();
    const body = { amountUsd: '10', reason: 'goodwill', idempotencyKey: k };
    const results = await Promise.all([grant(body), grant(body), grant(body), grant(body)]);
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    expect(await wallet()).toBe(before + 10_000_000n);
    const replay = await grant(body);
    expect(replay.body).toMatchObject({ duplicate: true, credited: '$0.00' });
    expect(await wallet()).toBe(before + 10_000_000n);
  });

  it.each([
    [{ amountUsd: '0', reason: 'zero', idempotencyKey: 'zero-amount-1' }],
    [{ amountUsd: '-5', reason: 'negative', idempotencyKey: 'negative-amt-1' }],
    [{ amountUsd: '100000.01', reason: 'too much', idempotencyKey: 'too-much-001' }],
    [{ amountUsd: '1.234', reason: 'sub-cent', idempotencyKey: 'sub-cent-0001' }],
    [{ amountUsd: '5', reason: 'x', idempotencyKey: 'short-reason-1' }],
    [{ amountUsd: '5', reason: 'bad key', idempotencyKey: 'no spaces!' }],
    [{ amountUsd: 5, reason: 'number', idempotencyKey: 'number-amount-1' }],
  ])('rejects invalid input %j without touching the ledger', async (body) => {
    const before = await wallet();
    const r = await grant(body);
    expect(r.status).toBe(400);
    expect(await wallet()).toBe(before);
  });

  it('returns 404 for an unknown organization', async () => {
    const r = await grant(
      { amountUsd: '5', reason: 'ghost org', idempotencyKey: key() },
      admin,
      'does-not-exist',
    );
    expect(r.status).toBe(404);
  });
});
