/** OMCP-1306: impressions (results with positions) and clicks (a call following a search returning it). */
import { randomUUID } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import type { SearchEventMessage, UsageEventMessage } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
const T0 = Date.now() - 60 * 60_000; // an hour ago: clear of everything else in the shared test DB

const at = (offsetS: number) => new Date(T0 + offsetS * 1000).toISOString();
const msg = (event: object, i = 0) => ({ id: `${T0}-${i}`, event: event as never, deliveries: 1 });

function search(
  orgId: string,
  keyId: string | null,
  results: string[],
  offsetS: number,
): SearchEventMessage {
  return {
    type: 'search',
    id: randomUUID(),
    orgId,
    keyId,
    queryNorm: 'some need',
    queryHash: 'abcdef0123456789',
    resultCount: results.length,
    results,
    topId: results[0] ?? null,
    topBm25: 10,
    topCosine: 0.5,
    lexicalHits: 3,
    filtered: false,
    weak: false,
    latencyMs: 2,
    model: 'onemcp/hash-384-v1',
    at: at(offsetS),
  };
}

function call(
  orgId: string,
  keyId: string | null,
  capabilityId: string,
  offsetS: number,
): UsageEventMessage {
  return {
    type: 'usage',
    id: randomUUID(),
    orgId,
    keyId,
    capabilityId,
    providerSlug: capabilityId.split('.')[0]!,
    status: 'ok',
    errorCode: null,
    latencyMs: 5,
    upstreamLatencyMs: 3,
    costMicros: '0',
    cached: false,
    credentialMode: 'platform',
    responseBytes: 10,
    correlationId: randomUUID(),
    at: at(offsetS),
  };
}

const clicks = (ids: string[]) =>
  withSystem(db, 't', (tx) => tx.searchClick.findMany({ where: { id: { in: ids } } }));

beforeAll(async () => {
  upstream = await startMockUpstream();
  stack = await startStack({
    BILLING_DEMO_TOPUP: 'true',
    EGRESS_ALLOW_HTTP: 'true',
    EGRESS_ALLOW_PRIVATE: `localhost:${upstream.port}`,
  });
  workers = stack.api.get(WorkersService);
  await resetTestCatalog(db);
  await publishTestManifest(db, mockManifest(slug, upstream.port));
  await stack.gateway
    .get(await import('../../gateway/src/catalog/catalog.service.js').then((m) => m.CatalogService))
    .reload();
});
afterAll(async () => {
  await stack?.close();
  await upstream?.close();
  await db.$disconnect();
});

describe('click attribution (OMCP-1306)', () => {
  const [A, B] = [`org-${randomUUID()}`, `org-${randomUUID()}`];
  const [K1, K2] = ['key-1', 'key-2'];

  it('attributes a call to the latest search that returned it, with its position', async () => {
    const s1 = search(A, K1, ['x.a.one', 'x.a.two', 'x.a.three'], 0);
    const c1 = call(A, K1, 'x.a.two', 30);
    // Same batch, usage listed before the search: attribution must not depend on order.
    await workers.handleEvents([msg(c1, 1), msg(s1, 2)]);
    const [click] = await clicks([c1.id]);
    expect(click).toMatchObject({
      searchEventId: s1.id,
      orgId: A,
      capabilityId: 'x.a.two',
      position: 2,
    });
    expect(click?.createdAt.toISOString()).toBe(c1.at);
  });

  it('uses the latest matching search and respects the 10-minute window', async () => {
    const s1 = search(A, K1, ['x.b.one', 'x.b.two'], 100);
    const s2 = search(A, K1, ['x.b.two'], 220);
    const near = call(A, K1, 'x.b.two', 240); // 20 s after s2 → s2, position 1
    const late = call(A, K1, 'x.b.two', 220 + 11 * 60); // > 10 min after s2 → no click
    await workers.handleEvents([msg(s1, 3), msg(s2, 4), msg(near, 5), msg(late, 6)]);
    const got = await clicks([near.id, late.id]);
    expect(got.map((c) => c.id)).toEqual([near.id]);
    expect(got[0]).toMatchObject({ searchEventId: s2.id, position: 1 });
  });

  it('never attributes across keys, orgs, or to a capability that was not returned', async () => {
    const s = search(A, K1, ['x.c.one'], 500);
    const otherKey = call(A, K2, 'x.c.one', 510);
    const otherOrg = call(B, K1, 'x.c.one', 510);
    const notReturned = call(A, K1, 'x.c.other', 510);
    await workers.handleEvents([
      msg(s, 7),
      msg(otherKey, 8),
      msg(otherOrg, 9),
      msg(notReturned, 10),
    ]);
    expect(await clicks([otherKey.id, otherOrg.id, notReturned.id])).toEqual([]);
  });

  it('matches searches and calls that carry no key (OAuth) and is not confused by a keyed search', async () => {
    const keyless = search(A, null, ['x.d.one'], 700);
    const keyed = search(A, K1, ['x.d.one'], 705);
    const call1 = call(A, null, 'x.d.one', 710);
    await workers.handleEvents([msg(keyless, 11), msg(keyed, 12), msg(call1, 13)]);
    const [click] = await clicks([call1.id]);
    expect(click?.searchEventId).toBe(keyless.id);
  });

  it('is idempotent: redelivery adds no second click', async () => {
    const s = search(A, K1, ['x.e.one'], 900);
    const c = call(A, K1, 'x.e.one', 905);
    const batch = [msg(s, 14), msg(c, 15)];
    await workers.handleEvents(batch);
    await workers.handleEvents(batch);
    expect(await clicks([c.id])).toHaveLength(1);
  });

  it('keeps the ordered result list of a search (impressions)', async () => {
    const s = search(A, K1, ['x.f.one', 'x.f.two', 'x.f.three'], 1100);
    await workers.handleEvents([msg(s, 16)]);
    const row = await withSystem(db, 't', (tx) =>
      tx.searchEvent.findUnique({ where: { id: s.id } }),
    );
    expect(row?.results).toEqual(['x.f.one', 'x.f.two', 'x.f.three']);
  });
});

describe('end to end through the real MCP gateway', () => {
  it('a search followed by a call becomes an impression and a click at the right position', async () => {
    const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `sc-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Search Console Co',
    });
    const token = signup.body.token as string;
    const orgId = signup.body.org.id as string;
    await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, token);
    const key = (await http(stack.apiUrl, 'POST', '/v1/api-keys', { name: 'sc' }, token)).body
      .key as string;

    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, key);
    // Other suites publish mocks with the same description, so search by the exact capability id: it always
    // ranks first, whatever else is in the shared test catalog.
    const target = `${slug}.price.simple`;
    const found = await callTool(client, 'onemcp_search', { query: target, limit: 5 });
    const ids = (found.body.results as { id: string }[]).map((r) => r.id);
    expect(ids[0]).toBe(target);
    const r = await callTool(client, 'onemcp_call', { id: target, args: { ids: 'a' } });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    await client.close();
    for (let i = 0; i < 20; i++) if ((await workers.events.tick()) === 0) break;

    const searchRow = await withSystem(db, 't', (tx) =>
      tx.searchEvent.findFirst({ where: { orgId }, orderBy: { createdAt: 'desc' } }),
    );
    expect(searchRow?.results).toEqual(ids);
    const click = await withSystem(db, 't', (tx) =>
      tx.searchClick.findFirst({ where: { orgId, capabilityId: target } }),
    );
    expect(click).toMatchObject({
      searchEventId: searchRow?.id,
      position: ids.indexOf(target) + 1,
    });
  });
});
