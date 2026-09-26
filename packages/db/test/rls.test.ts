import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg, withSystem } from '../src/index.js';
import { appDb, createOrg } from './helpers.js';

const db = appDb();
let orgA: string;
let orgB: string;

beforeAll(async () => {
  orgA = await createOrg(db, 'A');
  orgB = await createOrg(db, 'B');
  for (const orgId of [orgA, orgB]) {
    await withOrg(db, orgId, (tx) =>
      tx.apiKey.create({
        data: { orgId, name: 'k', prefix: `p${orgId.slice(-11)}`, hash: 'h', scopes: ['*'] },
      }),
    );
  }
});
afterAll(() => db.$disconnect());

describe('RLS (OMCP-102)', () => {
  it('returns 0 rows on tenant tables without withOrg', async () => {
    expect(await db.apiKey.count()).toBe(0);
    expect(await db.org.count()).toBe(0);
    expect(await db.usageEvent.count()).toBe(0);
  });

  it('withOrg only exposes the given org', async () => {
    const keysA = await withOrg(db, orgA, (tx) => tx.apiKey.findMany());
    expect(keysA.length).toBe(1);
    expect(keysA.every((k) => k.orgId === orgA)).toBe(true);
    const orgs = await withOrg(db, orgA, (tx) => tx.org.findMany());
    expect(orgs.map((o) => o.id)).toEqual([orgA]);
  });

  it('cannot read another org by id, nor write rows for it', async () => {
    const leaked = await withOrg(db, orgA, (tx) => tx.apiKey.findMany({ where: { orgId: orgB } }));
    expect(leaked).toEqual([]);
    await expect(
      withOrg(db, orgA, (tx) =>
        tx.apiKey.create({
          data: { orgId: orgB, name: 'evil', prefix: `e${orgB.slice(-11)}`, hash: 'h', scopes: [] },
        }),
      ),
    ).rejects.toThrow();
  });

  it('cannot escape via raw SQL inside withOrg', async () => {
    const rows = await withOrg(
      db,
      orgA,
      (tx) =>
        tx.$queryRaw<
          { n: bigint }[]
        >`SELECT count(*)::bigint AS n FROM "ApiKey" WHERE "orgId" = ${orgB}`,
    );
    expect(rows[0]?.n).toBe(0n);
  });

  it('org context does not leak to the next transaction on the pooled connection', async () => {
    await withOrg(db, orgA, (tx) => tx.apiKey.count());
    expect(await db.apiKey.count()).toBe(0);
  });

  it('withSystem sees all orgs (explicit bypass)', async () => {
    const n = await withSystem(db, 'test', (tx) =>
      tx.apiKey.count({ where: { orgId: { in: [orgA, orgB] } } }),
    );
    expect(n).toBe(2);
  });

  it('requires an org id', async () => {
    await expect(withOrg(db, '', async () => 1)).rejects.toThrow(/orgId/);
  });
});
