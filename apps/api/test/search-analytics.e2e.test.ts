/** OMCP-1302: agent searches are recorded scrubbed, idempotently, honour the org opt-out and expire. */
import { randomUUID } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import { hashPassword, type SearchEventMessage } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { callTool, mcpClient } from '../../gateway/test/helpers.js';
import { LOGGER } from '../../gateway/src/infra/tokens.js';
import { WorkersService } from '../src/workers/workers.service.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
let workers: WorkersService;
let admin: string;
let org: { token: string; id: string; key: string };

async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++) if ((await workers.events.tick()) === 0) return;
}

async function search(query: string): Promise<void> {
  const client = await mcpClient(`${stack.gatewayUrl}/mcp`, org.key);
  try {
    await callTool(client, 'onemcp_search', { query });
  } finally {
    await client.close();
  }
  await drain();
}

const rows = () =>
  withSystem(db, 't', (tx) =>
    tx.searchEvent.findMany({ where: { orgId: org.id }, orderBy: { createdAt: 'asc' } }),
  );

function event(over: Partial<SearchEventMessage> = {}): SearchEventMessage {
  return {
    type: 'search',
    id: randomUUID(),
    orgId: org.id,
    keyId: null,
    queryNorm: 'some need',
    queryHash: 'abcdef0123456789',
    resultCount: 3,
    results: ['x.y.z'],
    topId: 'x.y.z',
    topBm25: 1,
    topCosine: 0.2,
    lexicalHits: 1,
    filtered: false,
    weak: true,
    latencyMs: 2,
    model: 'onemcp/hash-384-v1',
    at: new Date().toISOString(),
    ...over,
  };
}

beforeAll(async () => {
  stack = await startStack();
  workers = stack.api.get(WorkersService);
  const email = `op-${Date.now()}@test.dev`;
  const pw = await hashPassword('password123');
  await withSystem(db, 't', async (tx) => {
    const u = await tx.user.create({ data: { email, passwordHash: pw, isPlatformAdmin: true } });
    const o = await tx.org.create({ data: { name: 'Operator', slug: `op-${Date.now()}` } });
    await tx.membership.create({ data: { orgId: o.id, userId: u.id, role: 'owner' } });
  });
  admin = (await http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password: 'password123' }))
    .body.token;
  const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `sa-${Date.now()}@test.dev`,
    password: 'password123',
    orgName: 'Search Analytics Co',
  });
  const key = await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'k' }, s.body.token);
  org = { token: s.body.token, id: s.body.org.id, key: key.body.key };
  await drain();
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

describe('search analytics (OMCP-1302)', () => {
  it('stores the scrubbed query, never the raw identifiers, and does not log the text', async () => {
    const log = stack.gateway.get<Logger>(LOGGER);
    const spies = (['trace', 'debug', 'info', 'warn', 'error'] as const).map((l) =>
      vi.spyOn(log, l),
    );
    await search('tesla stock price for jan.kowalski@example.com');
    const [r] = await rows();
    expect(r?.queryNorm).toBe('tesla stock price for <email>');
    expect(r?.queryHash).toMatch(/^[0-9a-f]{16}$/);
    expect(r?.filtered).toBe(false);
    expect(r?.model).toBeTruthy();
    expect(r?.topBm25).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(r)).not.toContain('jan.kowalski');
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain('jan.kowalski');
      expect(JSON.stringify(s.mock.calls)).not.toContain('tesla stock');
      s.mockRestore();
    }
  });

  it('is idempotent: a redelivered event is stored once', async () => {
    const e = event();
    const batch = [{ id: '1-0', event: e as never, deliveries: 1 }];
    await workers.handleEvents(batch);
    await workers.handleEvents(batch);
    const n = await withSystem(db, 't', (tx) => tx.searchEvent.count({ where: { id: e.id } }));
    expect(n).toBe(1);
  });

  it('opt-out: only platform admins, erases stored text, and stops collecting text', async () => {
    const path = `/v1/admin/orgs/${org.id}/search-analytics`;
    expect((await http(stack.apiUrl, 'PUT', path, { enabled: false }, org.token)).status).toBe(403);
    expect(
      (
        await http(
          stack.apiUrl,
          'PUT',
          '/v1/admin/orgs/nope/search-analytics',
          { enabled: false },
          admin,
        )
      ).status,
    ).toBe(404);

    const before = (await rows()).filter((r) => r.queryNorm !== null).length;
    expect(before).toBeGreaterThan(0);
    const off = await http(stack.apiUrl, 'PUT', path, { enabled: false }, admin);
    expect(off.status).toBe(200);
    expect(off.body.erased).toBeGreaterThanOrEqual(before);
    expect((await rows()).every((r) => r.queryNorm === null && r.queryHash === null)).toBe(true);

    // The gateway caches org settings; a policy write invalidates that cache.
    await http(stack.apiUrl, 'PUT', '/v1/policies', { allow: [], deny: [] }, org.token);
    await new Promise((r) => setTimeout(r, 300));
    const count = (await rows()).length;
    await search('nft floor price on opensea');
    const after = await rows();
    expect(after.length).toBe(count + 1);
    const last = after[after.length - 1]!;
    expect(last.queryNorm).toBeNull();
    expect(last.queryHash).toBeNull();
    // Counters and signals still flow.
    expect(last.resultCount).toBeGreaterThanOrEqual(0);
    expect(last.model).toBeTruthy();
  });

  it('retention removes events older than 90 days and keeps recent ones', async () => {
    const old = event({ at: new Date(Date.now() - 100 * 86_400_000).toISOString() });
    const recent = event({ at: new Date(Date.now() - 10 * 86_400_000).toISOString() });
    await workers.handleEvents([
      { id: '2-0', event: old as never, deliveries: 1 },
      { id: '3-0', event: recent as never, deliveries: 1 },
    ]);
    expect(await workers.purgeSearchEvents()).toBeGreaterThanOrEqual(1);
    const left = await withSystem(db, 't', (tx) =>
      tx.searchEvent.findMany({ where: { id: { in: [old.id, recent.id] } } }),
    );
    expect(left.map((r) => r.id)).toEqual([recent.id]);
  });
});
