/** OMCP-406: org A must not see keys, credentials, usage, ledger or policies of org B (API + gateway). */
import { createDb } from '@onemcp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  byokManifest,
  callTool,
  mcpClient,
  publishTestManifest,
  randomSlug,
  startMockUpstream,
  type MockUpstream,
} from '../../gateway/test/helpers.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
let upstream: MockUpstream;
const byok = randomSlug('byok');
let A: { token: string; orgId: string };
let B: { token: string; orgId: string; keyId: string; credId: string };

beforeAll(async () => {
  upstream = await startMockUpstream();
  stack = await startStack({
    BILLING_DEMO_TOPUP: 'true',
    EGRESS_ALLOW_HTTP: 'true',
    EGRESS_ALLOW_PRIVATE: `localhost:${upstream.port}`,
  });
  await publishTestManifest(db, byokManifest(byok, upstream.port));
  const { CatalogService } = await import('../../gateway/src/catalog/catalog.service.js');
  await stack.gateway.get(CatalogService).reload();
  const signup = async (n: string) =>
    (
      await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
        email: `${n}-${Date.now()}@test.dev`,
        password: 'password123',
        orgName: n,
      })
    ).body;
  const a = await signup('iso-a');
  const b = await signup('iso-b');
  A = { token: a.token, orgId: a.org.id };
  const key = await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'b-key' }, b.token);
  const cred = await http(
    stack.apiUrl,
    'POST',
    '/v1/credentials',
    { name: byok, secret: 'BYOK-SECRET-123' },
    b.token,
  );
  await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, b.token);
  await http(stack.apiUrl, 'PUT', '/v1/policies', { allow: [], deny: ['secret.*'] }, b.token);
  B = { token: b.token, orgId: b.org.id, keyId: key.body.id, credId: cred.body.id };
  await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, A.token);
});
afterAll(async () => {
  await stack?.close();
  await upstream?.close();
  await db.$disconnect();
});

describe('tenant isolation (OMCP-406)', () => {
  it('API: lists only own resources', async () => {
    const keys = await http(stack.apiUrl, 'GET', '/v1/api-keys', undefined, A.token);
    expect(keys.body.find((k: { id: string }) => k.id === B.keyId)).toBeUndefined();
    const creds = await http(stack.apiUrl, 'GET', '/v1/credentials', undefined, A.token);
    expect(creds.body).toEqual([]);
    const ledger = await http(stack.apiUrl, 'GET', '/v1/billing/ledger', undefined, A.token);
    expect(ledger.body.every((e: { amount: string }) => e.amount === '$5.00')).toBe(true);
    expect((await http(stack.apiUrl, 'GET', '/v1/policies', undefined, A.token)).body.deny).toEqual(
      [],
    );
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/billing/balance', undefined, A.token)).body.balance,
    ).toBe('$5.00');
  });

  it('API: cannot mutate another org by id', async () => {
    expect(
      (await http(stack.apiUrl, 'DELETE', `/v1/api-keys/${B.keyId}`, undefined, A.token)).status,
    ).toBe(404);
    expect(
      (await http(stack.apiUrl, 'DELETE', `/v1/credentials/${B.credId}`, undefined, A.token))
        .status,
    ).toBe(404);
    expect(
      (await http(stack.apiUrl, 'POST', '/v1/auth/switch-org', { orgId: B.orgId }, A.token)).status,
    ).toBe(403);
  });

  it('API: session tokens cannot be forged or used without auth', async () => {
    expect((await http(stack.apiUrl, 'GET', '/v1/api-keys')).status).toBe(401);
    const forged = A.token.slice(0, -4) + 'AAAA';
    expect((await http(stack.apiUrl, 'GET', '/v1/api-keys', undefined, forged)).status).toBe(401);
  });

  it('gateway: org A cannot use org B BYOK credential', async () => {
    const aKey = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'a-key' }, A.token)).body
      .key as string;
    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, aKey);
    const r = await callTool(client, 'onemcp_call', { id: `${byok}.secret.check` });
    expect(r.body.error.code).toBe('FORBIDDEN');
    await client.close();
  });

  it('gateway: B uses its own BYOK credential (from the API, encrypted)', async () => {
    const bKey = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'b-key-2' }, B.token))
      .body.key as string;
    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, bKey);
    const r = await callTool(client, 'onemcp_call', { id: `${byok}.secret.check` });
    expect(r.body.data).toEqual({ sawKey: true });
    await client.close();
  });

  it('revoked keys stop working immediately (pub/sub invalidation)', async () => {
    const created = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'temp' }, A.token))
      .body;
    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, created.key);
    expect((await callTool(client, 'onemcp_balance', {})).isError).toBe(false);
    await client.close();
    await http(stack.apiUrl, 'DELETE', `/v1/api-keys/${created.id}`, undefined, A.token);
    await new Promise((r) => setTimeout(r, 100));
    const res = await fetch(`${stack.gatewayUrl}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${created.key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });
});
