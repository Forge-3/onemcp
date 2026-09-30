/**
 * OMCP-1307: search console for agents. Platform admins see everything; an API owner sees only the
 * capabilities of connectors their org owns, and only queries made by enough different orgs.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { HashingEmbedder } from '@onemcp/connector-sdk';
import { publishRawManifest } from '@onemcp/connector-sdk/publish';
import { createDb, withSystem } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, startStack, type AnyJson, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;

const letters = () =>
  Array.from(randomBytes(6), (b) => String.fromCharCode(97 + (b % 26))).join('');
const m = letters();
const capA = `x_a${m}.data.get`;
const capB = `x_b${m}.data.get`;
const platCap = `plat${m}.data.get`;
const hex = () => randomBytes(8).toString('hex');
const [h1, h2, h3, h4] = [hex(), hex(), hex(), hex()];
const TEXT = {
  q1: `quantum stock feed ${m}`,
  q2: `rare private need ${m}`,
  q3: `only for owner b ${m}`,
  q4: `rising demand ${m}`,
};
const day = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * day);
const searchers = ['s1', 's2', 's3', 's4'].map((s) => `${s}-${m}`);

let orgA: string;
let orgB: string;
let admin: string;
let tokenA: string;
let tokenB: string;
let tokenC: string;
let memberA: string;

const call = (base: string, path: string, token?: string) =>
  http(stack.apiUrl, 'GET', `/v1/${base}/console/${path}`, undefined, token);
const dev = (path: string, token: string) => call('developer', path, token);
const adm = (path: string) => call('admin', path, admin);

const manifest = (slug: string, cap: string) => ({
  schema: 'onemcp/connector@1',
  provider: { slug, name: `Console ${slug}` },
  adapter: 'http-manifest',
  base_url: 'https://api.console-test.example',
  egress: { allow_hosts: ['api.console-test.example'] },
  legal: { resale_approved: false },
  capabilities: [
    {
      id: cap,
      title: 'Get data',
      summary: 'Search console test capability returning data.',
      tags: ['console-test'],
      request: { method: 'GET', path: '/data' },
      input_schema: { type: 'object', properties: {} },
    },
  ],
});

function search(hash: string, text: string, org: string, results: string[], createdAt: Date) {
  return {
    id: randomUUID(),
    orgId: org,
    keyId: null,
    queryNorm: text,
    queryHash: hash,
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
    createdAt,
  };
}
const click = (
  s: { id: string; orgId: string; createdAt: Date },
  cap: string,
  position: number,
) => ({
  id: randomUUID(),
  searchEventId: s.id,
  orgId: s.orgId,
  capabilityId: cap,
  position,
  createdAt: s.createdAt,
});

async function signup(name: string) {
  const r = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `${name}-${Date.now()}-${m}@test.dev`,
    password: 'password123',
    orgName: name,
  });
  return { token: r.body.token as string, orgId: r.body.org.id as string };
}

beforeAll(async () => {
  stack = await startStack();
  const a = await signup('console-a');
  const b = await signup('console-b');
  const c = await signup('console-c');
  [orgA, orgB, tokenA, tokenB, tokenC] = [a.orgId, b.orgId, a.token, b.token, c.token];

  const email = `op-${Date.now()}-${m}@test.dev`;
  const memberEmail = `mem-${Date.now()}-${m}@test.dev`;
  const pw = await hashPassword('password123');
  await withSystem(db, 't', async (tx) => {
    const u = await tx.user.create({ data: { email, passwordHash: pw, isPlatformAdmin: true } });
    const o = await tx.org.create({ data: { name: 'Operator', slug: `op-${Date.now()}-${m}` } });
    await tx.membership.create({ data: { orgId: o.id, userId: u.id, role: 'owner' } });
    const mu = await tx.user.create({ data: { email: memberEmail, passwordHash: pw } });
    await tx.membership.create({ data: { orgId: orgA, userId: mu.id, role: 'member' } });
  });
  admin = (await http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password: 'password123' }))
    .body.token;
  memberA = (
    await http(stack.apiUrl, 'POST', '/v1/auth/login', {
      email: memberEmail,
      password: 'password123',
    })
  ).body.token;

  for (const [slug, cap, owner] of [
    [`x_a${m}`, capA, orgA],
    [`x_b${m}`, capB, orgB],
  ] as const) {
    const r = await publishRawManifest(manifest(slug, cap), {
      db,
      embedder: new HashingEmbedder(),
      ownerOrgId: owner,
    });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
  }

  // Positions: platCap 1, capA 2, capB 3.
  const list = [platCap, capA, capB];
  const s1 = [ago(20), ago(19), ago(3), ago(2)].map((t, i) =>
    search(h1, TEXT.q1, searchers[i]!, list, t),
  );
  const s2 = [search(h2, TEXT.q2, searchers[0]!, [capA], ago(2))];
  const s3 = searchers.slice(0, 3).map((o) => search(h3, TEXT.q3, o, [capB], ago(2)));
  // Trending: 1 search in the first half of the 30-day window, 8 in the second, from 4 orgs.
  const s4 = [
    search(h4, TEXT.q4, searchers[0]!, [capA], ago(25)),
    ...Array.from({ length: 8 }, (_, i) =>
      search(h4, TEXT.q4, searchers[i % 4]!, [capA], ago(1 + (i % 3))),
    ),
  ];
  await withSystem(db, 't', async (tx) => {
    await tx.searchEvent.createMany({ data: [...s1, ...s2, ...s3, ...s4] });
    await tx.searchClick.createMany({
      data: [
        click(s1[2]!, capA, 2),
        click(s1[3]!, capA, 2),
        click(s1[3]!, capB, 3),
        click(s3[0]!, capB, 1),
      ],
    });
  });
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

describe('access', () => {
  it.each(['summary', 'capabilities', 'queries'])(
    '%s: developer door needs an owner or admin role',
    async (p) => {
      expect((await dev(p, memberA)).status).toBe(403);
      expect((await call('developer', p)).status).toBe(401);
    },
  );

  it.each(['summary', 'capabilities', 'queries'])(
    '%s: admin door is for platform admins only',
    async (p) => {
      expect((await call('admin', p, tokenA)).status).toBe(403);
      expect((await call('admin', p)).status).toBe(401);
    },
  );
});

describe('an API owner sees only their own capabilities', () => {
  it('summary counts impressions, clicks, CTR and position of own capabilities only', async () => {
    const r = (await dev('summary?days=30', tokenA)).body;
    // capA: q1 ×4 (position 2), q2 ×1 and q4 ×9 (position 1) = 14 impressions, 2 clicks.
    expect(r.impressions).toBe(14);
    expect(r.clicks).toBe(2);
    expect(r.ctrPct).toBe(14.3);
    expect(r.avgPosition).toBe(1.29);
    expect(r.capabilities).toBe(1);
    expect((r.daily as AnyJson[]).reduce((n, d) => n + d.impressions, 0)).toBe(14);
  });

  it('capabilities lists own capability and never the other owner or platform ones', async () => {
    const r = (await dev('capabilities?days=30', tokenA)).body;
    expect((r.rows as AnyJson[]).map((x) => x.capability)).toEqual([capA]);
    expect(r.rows[0]).toMatchObject({
      impressions: 14,
      clicks: 2,
      ctrPct: 14.3,
      avgClickPosition: 2,
    });
    const b = (await dev('capabilities?days=30', tokenB)).body;
    expect((b.rows as AnyJson[]).map((x) => x.capability)).toEqual([capB]);
    expect(b.rows[0]).toMatchObject({ impressions: 7, clicks: 2 });
  });

  it('shows query text only for queries made by enough different orgs and counts the rest', async () => {
    const r = (await dev('queries?days=30', tokenA)).body;
    const texts = (r.rows as AnyJson[]).map((x) => x.query);
    expect(texts).toContain(TEXT.q1);
    expect(texts).toContain(TEXT.q4);
    expect(texts).not.toContain(TEXT.q2); // one org only: identifying
    expect(r.minOrgsForText).toBe(3);
    expect(r.other).toEqual({ queries: 1, impressions: 1, clicks: 0 });
    const q1 = (r.rows as AnyJson[]).find((x) => x.query === TEXT.q1);
    // Clicks are scoped too: the click on the OTHER owner's capability is not counted here.
    expect(q1).toMatchObject({
      impressions: 4,
      clicks: 2,
      ctrPct: 50,
      avgPosition: 2,
      activeOrgs: 4,
    });
  });

  it('flags trending and new queries', async () => {
    const r = (await dev('queries?days=30&trending=1', tokenA)).body;
    expect((r.rows as AnyJson[]).map((x) => x.query)).toEqual([TEXT.q4]);
    expect(r.rows[0]).toMatchObject({ impressions: 9, trending: true, isNew: false });
    expect(r.rows[0].trendPct).toBeGreaterThanOrEqual(50);
  });

  it('never leaks the other owner, and never reveals org identities', async () => {
    const all = JSON.stringify([
      (await dev('summary?days=30', tokenA)).body,
      (await dev('capabilities?days=30', tokenA)).body,
      (await dev('queries?days=30', tokenA)).body,
    ]);
    for (const secret of [capB, platCap, TEXT.q3, orgB, ...searchers])
      expect(all).not.toContain(secret);
  });

  it('answers 404 for a capability of someone else or that does not exist (no oracle)', async () => {
    for (const cap of [capB, platCap, 'nope.nope.nope']) {
      const r = await dev(`queries?days=30&capability=${encodeURIComponent(cap)}`, tokenA);
      expect(r.status, cap).toBe(404);
    }
    const own = await dev(`queries?days=30&capability=${encodeURIComponent(capA)}`, tokenA);
    expect(own.status).toBe(200);
  });

  it('an org that owns nothing sees nothing (an empty scope never widens to everything)', async () => {
    const s = (await dev('summary?days=30', tokenC)).body;
    expect(s).toMatchObject({ impressions: 0, clicks: 0, capabilities: 0 });
    expect((await dev('capabilities?days=30', tokenC)).body.rows).toEqual([]);
    const q = (await dev('queries?days=30', tokenC)).body;
    expect(q.rows).toEqual([]);
    expect(q.other).toEqual({ queries: 0, impressions: 0, clicks: 0 });
  });

  it('cannot widen the scope through request parameters', async () => {
    const r = await dev(`capabilities?days=30&orgId=${orgB}&scope=all&ownerOrgId=${orgB}`, tokenA);
    expect((r.body.rows as AnyJson[]).map((x) => x.capability)).toEqual([capA]);
  });
});

describe('the platform admin sees everything', () => {
  it('lists every capability, including owners and the platform', async () => {
    const r = (await adm('capabilities?days=30&limit=200')).body;
    const caps = (r.rows as AnyJson[]).map((x) => x.capability);
    expect(caps).toEqual(expect.arrayContaining([capA, capB, platCap]));
    expect((r.rows as AnyJson[]).find((x) => x.capability === platCap)).toMatchObject({
      avgPosition: 1,
    });
  });

  it('sees all query texts, with no anonymity bucket', async () => {
    const r = (await adm('queries?days=30&limit=200')).body;
    const texts = (r.rows as AnyJson[]).map((x) => x.query);
    expect(texts).toEqual(expect.arrayContaining([TEXT.q1, TEXT.q2, TEXT.q3, TEXT.q4]));
    expect(r.other).toBeNull();
    expect(r.minOrgsForText).toBeNull();
  });

  it('can drill into any capability, and the summary covers all of them', async () => {
    const r = await adm(`queries?days=30&capability=${encodeURIComponent(capB)}&limit=200`);
    const texts = (r.body.rows as AnyJson[]).map((x) => x.query);
    expect(texts).toEqual(expect.arrayContaining([TEXT.q1, TEXT.q3]));
    expect(texts).not.toContain(TEXT.q4);
    expect((await adm('summary?days=30')).body.impressions).toBeGreaterThanOrEqual(21);
  });
});
