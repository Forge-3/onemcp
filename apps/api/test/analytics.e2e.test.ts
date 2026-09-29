/** OMCP-1303: operator analytics: API usage and demand, agent searches, catalog gaps and triage. */
import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishTestManifest } from '../../gateway/test/helpers.js';
import { gapPriority } from '../src/admin/analytics.logic.js';
import { http, startStack, type AnyJson, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
let admin: string;
let member: string;

const letters = () =>
  Array.from(randomBytes(6), (b) => String.fromCharCode(97 + (b % 26))).join('');
const hex = () => randomBytes(8).toString('hex');
const marker = letters();
const provider = `zz${marker}`;
const capability = `${provider}.data.get`;
const tag = `zztag${marker}`;
const term = `zq${marker}kx`;
const hashA = hex(); // 8 weak searches, 3 orgs, half of them empty → the top gap
const hashB = hex(); // 2 weak searches, 1 org
const hashFiltered = hex(); // weak, but narrowed by filters: never a catalog gap
const hashAnswered = hex(); // answered queries
const day = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * day);

const get = (path: string, token = admin) =>
  http(stack.apiUrl, 'GET', `/v1/admin/analytics/${path}`, undefined, token);
const find = <T extends { key?: string; id?: string }>(rows: T[], id: string) =>
  rows.find((r) => r.key === id || r.id === id);

function usage(orgId: string, over: Partial<{ status: string; cached: boolean; at: Date }> = {}) {
  return {
    id: randomUUID(),
    orgId,
    keyId: null,
    capabilityId: capability,
    providerSlug: provider,
    status: over.status ?? 'ok',
    errorCode: null,
    latencyMs: 40,
    upstreamLatencyMs: 30,
    costMicros: 1000n,
    cached: over.cached ?? false,
    credentialMode: 'platform',
    responseBytes: 100,
    correlationId: randomUUID(),
    createdAt: over.at ?? ago(2),
  };
}

function search(
  hash: string,
  orgId: string,
  over: Partial<{ weak: boolean; filtered: boolean; results: number; at: Date; text: string }> = {},
) {
  return {
    id: randomUUID(),
    orgId,
    keyId: null,
    queryNorm: over.text ?? `${term} stock price`,
    queryHash: hash,
    resultCount: over.results ?? 3,
    results: [],
    topId: 'some.closest.match',
    topBm25: 1,
    topCosine: 0.2,
    lexicalHits: 1,
    filtered: over.filtered ?? false,
    weak: over.weak ?? true,
    latencyMs: 2,
    model: 'onemcp/hash-384-v1',
    createdAt: over.at ?? ago(2),
  };
}

beforeAll(async () => {
  stack = await startStack();
  const email = `an-${Date.now()}@test.dev`;
  const pw = await hashPassword('password123');
  await withSystem(db, 't', async (tx) => {
    const u = await tx.user.create({ data: { email, passwordHash: pw, isPlatformAdmin: true } });
    const o = await tx.org.create({ data: { name: 'Operator', slug: `an-${Date.now()}` } });
    await tx.membership.create({ data: { orgId: o.id, userId: u.id, role: 'owner' } });
  });
  admin = (await http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password: 'password123' }))
    .body.token;
  member = (
    await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `anm-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Member Co',
    })
  ).body.token;

  await publishTestManifest(db, {
    schema: 'onemcp/connector@1',
    provider: { slug: provider, name: 'Analytics Test' },
    adapter: 'http-manifest',
    base_url: 'https://api.zz-analytics.example',
    egress: { allow_hosts: ['api.zz-analytics.example'] },
    legal: { resale_approved: false },
    capabilities: [
      {
        id: capability,
        title: 'Get data',
        summary: 'Analytics test capability returning price data.',
        tags: [tag],
        request: { method: 'GET', path: '/data' },
        input_schema: { type: 'object', properties: {} },
      },
    ],
  });

  await withSystem(db, 't', async (tx) => {
    // 10 calls from 3 orgs: 2 in the first half of the 30-day window, 8 in the second; 2 errors, 3 cached.
    await tx.usageEvent.createMany({
      data: [
        usage('u1', { at: ago(20) }),
        usage('u2', { at: ago(20) }),
        ...Array.from({ length: 5 }, () => usage('u1')),
        usage('u2', { status: 'error' }),
        usage('u3', { status: 'error' }),
        usage('u3', { cached: true }),
      ].map((r, i) => (i >= 7 ? r : { ...r, cached: i === 2 || i === 3 })),
    });
    await tx.searchEvent.createMany({
      data: [
        ...Array.from({ length: 8 }, (_, i) =>
          search(hashA, `o${(i % 3) + 1}`, { results: i % 2 === 0 ? 0 : 3 }),
        ),
        search(hashB, 'o1', { text: 'aapl earnings date' }),
        search(hashB, 'o1', { text: 'aapl earnings date' }),
        ...Array.from({ length: 5 }, () => search(hashFiltered, 'o1', { filtered: true })),
        ...Array.from({ length: 6 }, () =>
          search(hashAnswered, 'o2', { weak: false, text: 'ethereum gas price' }),
        ),
      ],
    });
  });
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

describe('analytics access (OMCP-1303)', () => {
  it.each(['overview', 'apis', 'searches', 'gaps'])('%s is for platform admins only', async (p) => {
    expect((await get(p, member)).status).toBe(403);
    expect((await http(stack.apiUrl, 'GET', `/v1/admin/analytics/${p}`)).status).toBe(401);
  });

  it('triage is for platform admins only', async () => {
    const r = await http(
      stack.apiUrl,
      'PUT',
      `/v1/admin/analytics/gaps/query:${hashB}`,
      { status: 'ignored' },
      member,
    );
    expect(r.status).toBe(403);
  });
});

describe('usage and demand', () => {
  it('overview totals and daily series', async () => {
    const r = await get('overview?days=30');
    expect(r.status).toBe(200);
    expect(r.body.usage.calls).toBeGreaterThanOrEqual(10);
    expect(r.body.usage.activeOrgs).toBeGreaterThanOrEqual(3);
    expect(r.body.searches.total).toBeGreaterThanOrEqual(21);
    expect(r.body.daily.usage.length).toBeGreaterThan(0);
    expect(r.body.daily.searches.length).toBeGreaterThan(0);
  });

  it('clamps the window instead of failing', async () => {
    expect((await get('overview?days=100000')).body.days).toBe(90);
    expect((await get('overview?days=abc')).body.days).toBe(30);
  });

  it('groups by provider with orgs, errors, latency and trend', async () => {
    const rows = (await get('apis?days=30&groupBy=provider')).body.rows as AnyJson[];
    const r = find(rows, provider);
    expect(r).toMatchObject({ calls: 10, activeOrgs: 3, errorRatePct: 20, p95Ms: 40 });
    // 2 calls in the first half of the window, 8 in the second: +300 %.
    expect(r.trendPct).toBe(300);
    expect(r.cost).toBe('$0.0100');
  });

  it('groups by capability and by technology tag', async () => {
    const caps = (await get('apis?days=30&groupBy=capability')).body.rows as AnyJson[];
    expect(find(caps, capability)).toMatchObject({ calls: 10, provider });
    const tags = (await get('apis?days=30&groupBy=tag')).body.rows as AnyJson[];
    expect(find(tags, tag)).toMatchObject({ calls: 10, activeOrgs: 3 });
  });
});

describe('searches and gaps', () => {
  it('lists the most frequent scrubbed searches', async () => {
    const rows = (await get('searches?days=30&limit=200')).body.rows as AnyJson[];
    const a = find(rows, `query:${hashA}`);
    expect(a).toMatchObject({ searches: 8, activeOrgs: 3, missedPct: 100 });
    expect(a.query).toBe(`${term} stock price`);
    expect(find(rows, `query:${hashAnswered}`)).toMatchObject({ searches: 6, missedPct: 0 });
  });

  it('ranks gaps by priority and leaves out filtered and answered searches', async () => {
    const r = (await get('gaps?days=30&limit=200')).body;
    const ids = (r.queries as AnyJson[]).map((q) => q.id);
    expect(ids).toContain(`query:${hashA}`);
    expect(ids).toContain(`query:${hashB}`);
    expect(ids).not.toContain(`query:${hashFiltered}`);
    expect(ids).not.toContain(`query:${hashAnswered}`);
    expect(ids.indexOf(`query:${hashA}`)).toBeLessThan(ids.indexOf(`query:${hashB}`));

    const a = find(r.queries as AnyJson[], `query:${hashA}`);
    // 8 searches, 3 orgs, half empty → severity 0.8; all in the second half → trend 2.
    expect(a.priority).toBe(
      gapPriority({ searches: 8, distinctOrgs: 3, severity: 0.8, recent: 8, previous: 0 }),
    );
    expect(a).toMatchObject({ emptyPct: 50, status: 'open', taskRef: null });
    expect(a.closestMatch).toBe('some.closest.match');
  });

  it('surfaces a distinctive term but not a generic one', async () => {
    const r = (await get('gaps?days=30&limit=200')).body;
    const t = find(r.terms as AnyJson[], `term:${term}`);
    expect(t).toMatchObject({ searches: 8, activeOrgs: 3, label: term });
    expect((r.terms as AnyJson[]).some((x) => x.id === 'term:price')).toBe(false);
  });
});

describe('gap triage', () => {
  const put = (id: string, body: unknown, token = admin) =>
    http(stack.apiUrl, 'PUT', `/v1/admin/analytics/gaps/${encodeURIComponent(id)}`, body, token);

  it('hides ignored gaps by default, shows them on request and audits the change', async () => {
    const r = await put(`query:${hashB}`, {
      status: 'ignored',
      taskRef: 'OMCP-1010',
      note: 'later',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ignored', taskRef: 'OMCP-1010', note: 'later' });

    const open = (await get('gaps?days=30&limit=200')).body.queries as AnyJson[];
    expect(find(open, `query:${hashB}`)).toBeUndefined();
    const ignored = (await get('gaps?days=30&status=ignored&limit=200')).body.queries as AnyJson[];
    expect(find(ignored, `query:${hashB}`)).toMatchObject({
      status: 'ignored',
      taskRef: 'OMCP-1010',
    });

    const audit = await withSystem(db, 't', (tx) =>
      tx.auditEvent.findFirst({
        where: { action: 'catalog.gap_triaged', target: `query:${hashB}` },
      }),
    );
    expect(audit).not.toBeNull();

    const back = await put(`query:${hashB}`, { status: 'planned', taskRef: null });
    expect(back.body).toMatchObject({ status: 'planned', taskRef: null, note: 'later' });
    const planned = (await get('gaps?days=30&limit=200')).body.queries as AnyJson[];
    expect(find(planned, `query:${hashB}`)).toMatchObject({ status: 'planned' });
  });

  it('triages a term gap and rejects bad input', async () => {
    expect((await put(`term:${term}`, { status: 'covered', taskRef: 'OMCP-1010' })).status).toBe(
      200,
    );
    const terms = (await get('gaps?days=30&limit=200')).body.terms as AnyJson[];
    expect(find(terms, `term:${term}`)).toBeUndefined();

    expect((await put('nonsense', { status: 'ignored' })).status).toBe(400);
    expect((await put(`query:${hashA}`, { status: 'bogus' })).status).toBe(400);
    expect((await put(`query:${hashA}`, { status: 'open', taskRef: 'TASK-1' })).status).toBe(400);
  });
});
