import { createDb, getAccountBalance, withSystem } from '@onemcp/db';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, startStack, type Stack } from './helpers.js';

const SECRET = 'whsec_test_onemcp_secret_1234567890';
const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;

beforeAll(async () => {
  stack = await startStack({
    STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_SECRET_KEY: '',
    BILLING_DEMO_TOPUP: 'false',
  });
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

function event(
  type: string,
  object: Record<string, unknown>,
  id = `evt_${Math.random().toString(36).slice(2)}`,
) {
  return {
    id,
    object: 'event',
    type,
    api_version: '2025-01-01',
    created: Math.floor(Date.now() / 1000),
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: null,
  };
}

async function send(payload: object, secret = SECRET) {
  const body = JSON.stringify(payload);
  const sig = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  const res = await fetch(`${stack.apiUrl}/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': sig },
    body,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function orgWithTopup() {
  const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `stripe-${Date.now()}-${Math.random()}@test.dev`,
    password: 'password123',
    orgName: 'Stripe Co',
  });
  const orgId = s.body.org.id as string;
  const topup = await withSystem(db, 't', (tx) =>
    tx.topUp.create({
      data: { orgId, amountMicros: 20_000_000n, status: 'pending', stripeSessionId: `cs_${orgId}` },
    }),
  );
  return { orgId, token: s.body.token as string, topup };
}

const wallet = (orgId: string) =>
  withSystem(db, 't', (tx) => getAccountBalance(tx, orgId, 'wallet'));

describe('Stripe webhooks (OMCP-503)', () => {
  it('without Stripe/demo configured, top-up is refused clearly', async () => {
    const { token } = await orgWithTopup();
    const r = await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '10' }, token);
    expect(r.status).toBe(501);
    expect(r.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('rejects bad signatures', async () => {
    const r = await send(
      event('checkout.session.completed', {}),
      'whsec_wrong_secret_000000000000',
    );
    expect(r.status).toBe(400);
    const raw = await fetch(`${stack.apiUrl}/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(raw.status).toBe(400);
  });

  it('credits a completed checkout exactly once (idempotent by event.id and by session)', async () => {
    const { orgId, topup } = await orgWithTopup();
    const session = {
      id: `cs_${orgId}`,
      object: 'checkout.session',
      payment_status: 'paid',
      amount_total: 2000,
      metadata: { orgId, topupId: topup.id },
      payment_intent: `pi_${orgId}`,
    };
    const e = event('checkout.session.completed', session);
    expect((await send(e)).body).toEqual({ received: true, duplicate: false });
    expect((await send(e)).body).toEqual({ received: true, duplicate: true });
    // Same session delivered under a different event id (Stripe retries can): still once.
    expect((await send(event('checkout.session.completed', session))).status).toBe(200);
    expect(await wallet(orgId)).toBe(20_000_000n);
    const t = await withSystem(db, 't', (tx) =>
      tx.topUp.findUniqueOrThrow({ where: { id: topup.id } }),
    );
    expect(t.status).toBe('completed');
  });

  it('handles partial and full refunds and disputes', async () => {
    const { orgId, topup } = await orgWithTopup();
    await send(
      event('checkout.session.completed', {
        id: `cs_${orgId}`,
        payment_status: 'paid',
        amount_total: 2000,
        metadata: { topupId: topup.id },
        payment_intent: `pi_${orgId}`,
      }),
    );
    await send(
      event('charge.refunded', {
        id: `ch_${orgId}`,
        payment_intent: `pi_${orgId}`,
        amount_refunded: 500,
        refunded: false,
      }),
    );
    expect(await wallet(orgId)).toBe(15_000_000n);
    const full = event('charge.refunded', {
      id: `ch_${orgId}`,
      payment_intent: `pi_${orgId}`,
      amount_refunded: 2000,
      refunded: true,
    });
    await send(full);
    await send({ ...full, id: `${full.id}_retry` });
    expect(await wallet(orgId)).toBe(0n);
    await send(
      event('charge.dispute.created', {
        id: `dp_${orgId}`,
        payment_intent: `pi_${orgId}`,
        amount: 2000,
      }),
    );
    expect(await wallet(orgId)).toBe(-20_000_000n);
    const org = await withSystem(db, 't', (tx) =>
      tx.org.findUniqueOrThrow({ where: { id: orgId } }),
    );
    expect(org.status).toBe('restricted');
  });
});
