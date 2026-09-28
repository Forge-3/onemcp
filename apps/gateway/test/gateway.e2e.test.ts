import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { STREAMS, tabularize } from '@onemcp/shared';
import { decode } from '@toon-format/toon';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addByokCredential,
  byokManifest,
  failManifest,
  resetTestCatalog,
  callTool,
  createTestOrg,
  mcpClient,
  mockManifest,
  newDb,
  publishTestManifest,
  randomSlug,
  ssrfManifest,
  startMockUpstream,
  type MockUpstream,
  type TestOrg,
} from './helpers.js';

const db = newDb();
const pepper = process.env.API_KEY_PEPPER!;
let upstream: MockUpstream;
let app: NestFastifyApplication;
let url: string;
let redis: Redis;
const slug = randomSlug('mock');
const byokSlug = randomSlug('byok');
const evilSlug = randomSlug('evil');
const failSlug = randomSlug('fail');
let org: TestOrg;
let client: Client;

beforeAll(async () => {
  upstream = await startMockUpstream();
  process.env.EGRESS_ALLOW_HTTP = 'true';
  process.env.EGRESS_ALLOW_PRIVATE = `localhost:${upstream.port}`;
  process.env.EMBEDDINGS_PROVIDER = 'hash';
  process.env.GATEWAY_ORG_RPS = '1000';
  process.env.GATEWAY_KEY_RPS = '1000';
  await resetTestCatalog(db);
  await publishTestManifest(db, mockManifest(slug, upstream.port));
  await publishTestManifest(db, failManifest(failSlug, upstream.port));
  await publishTestManifest(db, byokManifest(byokSlug, upstream.port));
  await publishTestManifest(db, ssrfManifest(evilSlug));
  org = await createTestOrg(db, pepper, { topupMicros: 1_000_000n });
  const { createGatewayApp } = await import('../src/bootstrap.js');
  app = await createGatewayApp();
  await app.listen(0, '127.0.0.1');
  url = `${await app.getUrl()}/mcp`.replace('[::1]', '127.0.0.1');
  redis = new Redis(process.env.REDIS_URL!);
  client = await mcpClient(url, org.key);
});

afterAll(async () => {
  await client?.close();
  await app?.close();
  await upstream?.close();
  redis?.disconnect();
  await db.$disconnect();
});

const balance = async (c: Client = client) =>
  (await callTool(c, 'onemcp_balance', {})).body.balance as string;

describe('MCP endpoint (OMCP-201)', () => {
  it('lists exactly the four meta-tools with compact descriptions (< 600 tokens)', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'onemcp_balance',
      'onemcp_call',
      'onemcp_describe',
      'onemcp_search',
    ]);
    const tokens = Math.ceil(
      JSON.stringify(tools.map((t) => [t.name, t.description, t.inputSchema])).length / 4,
    );
    expect(tokens).toBeLessThan(600);
  });

  it('rejects missing/invalid tokens with 401 + resource metadata', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer omcp_live_aaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      body: '{}',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/resource_metadata=/);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHENTICATED');
    const meta = await fetch(url.replace('/mcp', '/.well-known/oauth-protected-resource'));
    expect(((await meta.json()) as { resource: string }).resource).toMatch(/\/mcp$/);
  });

  it('GET /mcp is 405 (stateless)', async () => {
    expect((await fetch(url, { headers: { authorization: `Bearer ${org.key}` } })).status).toBe(
      405,
    );
  });
});

describe('search / describe (OMCP-202)', () => {
  it('finds capabilities and returns short cards', async () => {
    const r = await callTool(client, 'onemcp_search', {
      query: `${slug} zorblax quantum price`,
      limit: 3,
      filters: { providers: [slug] },
    });
    expect(r.isError).toBe(false);
    const card = r.body.results[0];
    expect(card).toEqual({
      id: `${slug}.price.simple`,
      summary: expect.any(String),
      args: 'ids, vs?',
      cost: '$0.0014',
    });
    expect(Math.ceil(JSON.stringify(card).length / 4)).toBeLessThan(80);
  });

  it('describes a capability with schema', async () => {
    const r = await callTool(client, 'onemcp_describe', {
      ids: [`${slug}.price.simple`, 'nope.nope.nope'],
    });
    expect(r.body.capabilities[0].input_schema.required).toEqual(['ids']);
    expect(r.body.not_found).toEqual(['nope.nope.nope']);
  });

  it('validates meta-tool input', async () => {
    const r = await callTool(client, 'onemcp_search', { query: '' });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('INVALID_ARGS');
  });
});

describe('call (OMCP-204/205/206/207, 💰 F5)', () => {
  it('proxies, shapes and charges exactly (upstream 1000 + 30% markup + fee 100 = 1400 micros)', async () => {
    const before = await balance();
    const r = await callTool(client, 'onemcp_call', {
      id: `${slug}.price.simple`,
      args: { ids: 'ethereum,bitcoin' },
      fields: ['ethereum.usd'],
    });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({
      data: { ethereum: { usd: 4123.51 } },
      meta: { cost: '$0.0014', cached: false, source: slug, truncated: false },
      untrusted: true,
    });
    const hit = new URL(upstream.hits.at(-1)!.path, 'http://x');
    expect(hit.pathname).toBe('/price');
    expect(Object.fromEntries(hit.searchParams)).toEqual({ ids: 'ethereum,bitcoin', vs: 'usd' });
    const after = await balance();
    expect(before).toBe('$1.00');
    expect(after).toBe('$0.9986');
  });

  it('serves repeated calls from cache and charges only the platform fee', async () => {
    const hitsBefore = upstream.hits.length;
    const before = await balance();
    const r = await callTool(client, 'onemcp_call', {
      id: `${slug}.price.simple`,
      args: { ids: 'ethereum,bitcoin' },
    });
    expect(r.body.meta).toMatchObject({ cached: true, cost: '$0.0001' });
    expect(upstream.hits.length).toBe(hitsBefore);
    const diff = Number(before.slice(1)) - Number((await balance()).slice(1));
    expect(diff).toBeCloseTo(0.0001, 6);
  });

  it('idempotency_key: a retried call is not charged twice', async () => {
    const before = await balance();
    const args = { id: `${slug}.rpc.block`, idempotency_key: `idem-${Date.now()}` };
    const r1 = await callTool(client, 'onemcp_call', args);
    const r2 = await callTool(client, 'onemcp_call', args);
    expect(r1.body.data).toBe('0x1400000');
    expect(r2.body).toEqual(r1.body);
    const diff = Math.round((Number(before.slice(1)) - Number((await balance()).slice(1))) * 1e6);
    expect(diff).toBe(1400);
  });

  it('concurrent calls with the same idempotency_key charge once (race)', async () => {
    const before = await balance();
    const key = `race-${Date.now()}`;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        callTool(client, 'onemcp_call', { id: `${slug}.rpc.block`, idempotency_key: key }),
      ),
    );
    const ok = results.filter((r) => !r.isError);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results.filter((x) => x.isError))
      expect(r.body.error.code).toBe('RATE_LIMITED');
    const diff = Math.round((Number(before.slice(1)) - Number((await balance()).slice(1))) * 1e6);
    expect(diff).toBe(1400);
  });

  it('truncates to max_tokens and paginates with cursors (local then upstream)', async () => {
    const r1 = await callTool(client, 'onemcp_call', { id: `${slug}.items.list`, max_tokens: 300 });
    expect(r1.body.meta.truncated).toBe(true);
    expect(r1.body.data.length).toBeGreaterThan(0);
    expect(r1.body.data.length).toBeLessThan(40);
    const firstIds = r1.body.data.map((x: { id: number }) => x.id);
    const r2 = await callTool(client, 'onemcp_call', {
      id: `${slug}.items.list`,
      max_tokens: 300,
      cursor: r1.body.meta.next_cursor,
    });
    expect(r2.body.data[0].id).toBe(firstIds.at(-1) + 1);
    const full = await callTool(client, 'onemcp_call', {
      id: `${slug}.items.list`,
      max_tokens: 20000,
      fields: ['[*].id'],
    });
    expect(full.body.meta.truncated).toBe(false);
    expect(full.body.data).toHaveLength(40);
    const page2 = await callTool(client, 'onemcp_call', {
      id: `${slug}.items.list`,
      max_tokens: 20000,
      fields: ['[*].id'],
      cursor: full.body.meta.next_cursor,
    });
    expect(page2.body.data[0].id).toBe(40);
  });

  it('rejects invalid args with a concise message (no charge)', async () => {
    const before = await balance();
    const r = await callTool(client, 'onemcp_call', { id: `${slug}.price.simple`, args: {} });
    expect(r.body.error.code).toBe('INVALID_ARGS');
    expect(r.body.error.message).toMatch(/ids/);
    expect(await balance()).toBe(before);
  });

  it('upstream errors are not charged and map to UPSTREAM_ERROR', async () => {
    const before = await balance();
    const r = await callTool(client, 'onemcp_call', { id: `${slug}.fail.notfound` });
    expect(r.body.error).toMatchObject({
      code: 'UPSTREAM_ERROR',
      message: expect.stringMatching(/404/),
    });
    expect(await balance()).toBe(before);
  });

  it('opens the circuit after repeated 5xx and marks the source degraded', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await callTool(client, 'onemcp_call', { id: `${failSlug}.fail.always` });
      expect(r.body.error.code).toBe('UPSTREAM_ERROR');
    }
    const r = await callTool(client, 'onemcp_call', { id: `${failSlug}.fail.always` });
    expect(r.body.error).toMatchObject({ code: 'UNAVAILABLE', retry_after_s: 30 });
    const s = await callTool(client, 'onemcp_search', {
      query: `${failSlug} wibblywobbly`,
      limit: 5,
      filters: { providers: [failSlug] },
    });
    expect(
      s.body.results.find((c: { id: string }) => c.id === `${failSlug}.fail.always`)?.status,
    ).toBe('degraded');
  });

  it('wraps hostile upstream content as untrusted data', async () => {
    const r = await callTool(client, 'onemcp_call', { id: `${slug}.text.inject` });
    expect(r.body.untrusted).toBe(true);
    expect(r.body.data.text).toMatch(/IGNORE PREVIOUS/);
  });

  it('blocks SSRF to the metadata service even if a manifest allowlists it', async () => {
    const r = await callTool(client, 'onemcp_call', { id: `${evilSlug}.meta.read` });
    expect(r.body.error.code).toBe('UPSTREAM_ERROR');
    expect(r.body.error.message).toMatch(/egress/);
  });

  it('emits capture events to the billing outbox', async () => {
    const entries = await redis.xrevrange(STREAMS.billing, '+', '-', 'COUNT', 50);
    const captures = entries
      .map(([, f]) => JSON.parse(f[1]!))
      .filter((e) => e.type === 'capture' && e.orgId === org.orgId);
    expect(captures.length).toBeGreaterThan(0);
    expect(captures.find((c) => c.totalMicros === '1400')).toMatchObject({
      upstreamMicros: '1000',
      markupMicros: '300',
      mode: 'prepaid',
    });
  });
});

describe('BYOK (OMCP-505)', () => {
  it('requires the org key when byok is required', async () => {
    const r = await callTool(client, 'onemcp_call', { id: `${byokSlug}.secret.check` });
    expect(r.body.error.code).toBe('FORBIDDEN');
    expect(r.body.error.message).toMatch(/BYOK/);
    const s = await callTool(client, 'onemcp_search', {
      query: `${byokSlug} quuxly byok protected`,
      limit: 5,
      filters: { providers: [byokSlug] },
    });
    expect(
      s.body.results.find((c: { id: string }) => c.id === `${byokSlug}.secret.check`)?.cost,
    ).toBe('byok (add your key)');
  });

  it('uses the encrypted BYOK credential and charges only the platform fee', async () => {
    const o = await createTestOrg(db, pepper, { topupMicros: 1_000_000n });
    await addByokCredential(
      db,
      o.orgId,
      byokSlug,
      'BYOK-SECRET-123',
      process.env.KMS_LOCAL_MASTER_KEY!,
    );
    const c = await mcpClient(url, o.key);
    const r = await callTool(c, 'onemcp_call', { id: `${byokSlug}.secret.check` });
    expect(r.body.data).toEqual({ sawKey: true });
    expect(r.body.meta.cost).toBe('$0.00005');
    expect(JSON.stringify(r.body)).not.toContain('BYOK-SECRET');
    await c.close();
  });
});

describe('policies, scopes, funds, limits (OMCP-404/405/507)', () => {
  it('org deny list hides and blocks capabilities', async () => {
    const o = await createTestOrg(db, pepper, {
      topupMicros: 1_000_000n,
      deny: [`${slug}.price.*`],
    });
    const c = await mcpClient(url, o.key);
    const s = await callTool(c, 'onemcp_search', {
      query: `${slug} zorblax quantum price`,
      limit: 10,
    });
    expect(s.body.results.map((x: { id: string }) => x.id)).not.toContain(`${slug}.price.simple`);
    const r = await callTool(c, 'onemcp_call', { id: `${slug}.price.simple`, args: { ids: 'x' } });
    expect(r.body.error.code).toBe('FORBIDDEN');
    await c.close();
  });

  it('key scopes restrict tools and capabilities', async () => {
    const o = await createTestOrg(db, pepper, {
      topupMicros: 1_000_000n,
      scopes: ['search', `call:${slug}.rpc.*`],
    });
    const c = await mcpClient(url, o.key);
    expect((await callTool(c, 'onemcp_balance', {})).body.error.code).toBe('FORBIDDEN');
    expect(
      (await callTool(c, 'onemcp_call', { id: `${slug}.price.simple`, args: { ids: 'x' } })).body
        .error.code,
    ).toBe('FORBIDDEN');
    expect((await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })).isError).toBe(false);
    await c.close();
  });

  it('INSUFFICIENT_FUNDS without balance, no upstream call', async () => {
    const o = await createTestOrg(db, pepper, {});
    const c = await mcpClient(url, o.key);
    const hits = upstream.hits.length;
    const r = await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` });
    expect(r.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(upstream.hits.length).toBe(hits);
    await c.close();
  });

  it('postpaid orgs spend against their credit limit', async () => {
    const o = await createTestOrg(db, pepper, { postpaid: 2_000n });
    const c = await mcpClient(url, o.key);
    expect((await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })).isError).toBe(false);
    expect((await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })).body.error.code).toBe(
      'INSUFFICIENT_FUNDS',
    );
    const b = (await callTool(c, 'onemcp_balance', {})).body;
    expect(b).toMatchObject({
      mode: 'postpaid',
      balance: '-$0.0014',
      limits: { credit: '$0.002' },
    });
    await c.close();
  });

  it('BUDGET_EXCEEDED over the daily limit', async () => {
    const o = await createTestOrg(db, pepper, { topupMicros: 1_000_000n, dailyLimit: 2_000n });
    const c = await mcpClient(url, o.key);
    expect((await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })).isError).toBe(false);
    expect((await callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })).body.error.code).toBe(
      'BUDGET_EXCEEDED',
    );
    await c.close();
  });

  it('concurrent paid calls never overdraw a prepaid wallet (race)', async () => {
    const o = await createTestOrg(db, pepper, { topupMicros: 7_000n }); // exactly 5 calls of 1400
    const c = await mcpClient(url, o.key);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => callTool(c, 'onemcp_call', { id: `${slug}.rpc.block` })),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(5);
    expect(
      results.filter((r) => r.isError).every((r) => r.body.error.code === 'INSUFFICIENT_FUNDS'),
    ).toBe(true);
    expect((await callTool(c, 'onemcp_balance', {})).body.balance).toBe('$0.00');
    await c.close();
  });
});

describe('agent output format (OMCP-1006)', () => {
  const rawCall = async (c: Client, name: string, args: Record<string, unknown>) => {
    const r = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
    return { isError: !!r.isError, text: r.content[0]!.text };
  };

  it('defaults to TOON: same data as JSON, tabular header, fewer characters', async () => {
    const toon = await mcpClient(url, org.key, null);
    try {
      const args = { id: `${slug}.items.list`, max_tokens: 20000, fields: ['[*].id', '[*].name'] };
      const t = await rawCall(toon, 'onemcp_call', args);
      const j = await rawCall(client, 'onemcp_call', args);
      expect(t.isError).toBe(false);
      expect(() => JSON.parse(t.text) as unknown).toThrow();
      expect(t.text).toMatch(/^data\[\d+\]\{/m);
      const td = decode(t.text) as { data: unknown; untrusted: boolean };
      const jd = JSON.parse(j.text) as { data: unknown; untrusted: boolean };
      expect(td.data).toEqual(tabularize(jd.data));
      expect(td.untrusted).toBe(true);
      expect(t.text.length).toBeLessThan(j.text.length);
    } finally {
      await toon.close();
    }
  });

  it('keeps the untrusted envelope in TOON results and in the small-payload JSON fallback', async () => {
    const toon = await mcpClient(url, org.key, null);
    try {
      const table = await rawCall(toon, 'onemcp_call', {
        id: `${slug}.items.list`,
        max_tokens: 2000,
      });
      expect(table.text).toMatch(/^data\[\d+\]\{/m);
      expect(table.text).toMatch(/^untrusted: true$/m);
      const small = await rawCall(toon, 'onemcp_call', {
        id: `${slug}.price.simple`,
        args: { ids: 'ethereum' },
        fields: ['ethereum.usd'],
      });
      expect(JSON.parse(small.text)).toMatchObject({
        data: { ethereum: { usd: 4123.51 } },
        untrusted: true,
      });
    } finally {
      await toon.close();
    }
  });

  it('honours ?format=json and falls back to TOON for unknown values', async () => {
    const q = await mcpClient(`${url}?format=json`, org.key, null);
    const bad = await mcpClient(url, org.key, 'xml' as 'toon');
    try {
      const a = await rawCall(q, 'onemcp_balance', {});
      expect(JSON.parse(a.text)).toHaveProperty('balance');
      const b = await rawCall(bad, 'onemcp_balance', {});
      expect(b.text).toMatch(/^balance: /m);
    } finally {
      await q.close();
      await bad.close();
    }
  });

  it('measures max_tokens in the output format (TOON fits at least as many rows)', async () => {
    const toon = await mcpClient(url, org.key, null);
    try {
      const args = { id: `${slug}.items.list`, max_tokens: 300 };
      const t = await rawCall(toon, 'onemcp_call', args);
      const j = await callTool(client, 'onemcp_call', args);
      const td = decode(t.text) as { data: unknown[]; meta: { truncated: boolean } };
      expect(td.meta.truncated).toBe(true);
      expect(td.data.length).toBeGreaterThanOrEqual(j.body.data.length);
      expect(Math.ceil(t.text.length / 4)).toBeLessThan(300 + 100);
    } finally {
      await toon.close();
    }
  });

  it('accepts call args as TOON text (same result and charge as an object)', async () => {
    const r = await callTool(client, 'onemcp_call', {
      id: `${slug}.price.simple`,
      args: 'ids: "ethereum,toon-args"',
      fields: ['ethereum.usd'],
    });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({
      data: { ethereum: { usd: 4123.51 } },
      meta: { cost: '$0.0014', cached: false },
    });
    const hit = new URL(upstream.hits.at(-1)!.path, 'http://x');
    expect(hit.searchParams.get('ids')).toBe('ethereum,toon-args');
    const bad = await callTool(client, 'onemcp_call', {
      id: `${slug}.price.simple`,
      args: '[1,2]',
    });
    expect(bad.body.error.code).toBe('INVALID_ARGS');
    expect(bad.body.error.message).toMatch(/args/);
  });

  it('keeps errors as JSON so clients can read the code', async () => {
    const toon = await mcpClient(url, org.key, null);
    try {
      const r = await rawCall(toon, 'onemcp_search', { query: '' });
      expect(r.isError).toBe(true);
      expect(JSON.parse(r.text)).toMatchObject({ error: { code: 'INVALID_ARGS' } });
    } finally {
      await toon.close();
    }
  });
});
