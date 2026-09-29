import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg, withSystem } from '../src/index.js';
import { appDb, createOrg } from './helpers.js';

const db = appDb();
let orgA: string;
let orgB: string;

const row = (orgId: string) => ({
  id: randomUUID(),
  orgId,
  queryNorm: 'some need',
  queryHash: 'abcdef0123456789',
  resultCount: 1,
  topBm25: 1,
  topCosine: 0.2,
  lexicalHits: 1,
  filtered: false,
  weak: true,
  latencyMs: 1,
  model: 'test',
});

beforeAll(async () => {
  orgA = await createOrg(db, 'SA');
  orgB = await createOrg(db, 'SB');
  for (const orgId of [orgA, orgB])
    await withOrg(db, orgId, (tx) => tx.searchEvent.create({ data: row(orgId) }));
});
afterAll(() => db.$disconnect());

describe('SearchEvent RLS (OMCP-1302)', () => {
  it('returns nothing without an org context', async () => {
    expect(await db.searchEvent.count()).toBe(0);
  });

  it('exposes only the own org and cannot write for another', async () => {
    const own = await withOrg(db, orgA, (tx) => tx.searchEvent.findMany());
    expect(own.length).toBe(1);
    expect(own.every((r) => r.orgId === orgA)).toBe(true);
    const leaked = await withOrg(db, orgA, (tx) =>
      tx.searchEvent.findMany({ where: { orgId: orgB } }),
    );
    expect(leaked).toEqual([]);
    await expect(
      withOrg(db, orgA, (tx) => tx.searchEvent.create({ data: row(orgB) })),
    ).rejects.toThrow();
  });

  it('cannot escape via raw SQL, but the control plane sees every org', async () => {
    const rows = await withOrg(
      db,
      orgA,
      (tx) =>
        tx.$queryRaw<
          { n: bigint }[]
        >`SELECT count(*)::bigint AS n FROM "SearchEvent" WHERE "orgId" = ${orgB}`,
    );
    expect(rows[0]?.n).toBe(0n);
    const all = await withSystem(db, 'test: all search events', (tx) =>
      tx.searchEvent.findMany({ where: { orgId: { in: [orgA, orgB] } } }),
    );
    expect(all.length).toBe(2);
  });
});
