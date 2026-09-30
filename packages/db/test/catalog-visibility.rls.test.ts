import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg, withSystem } from '../src/index.js';
import { appDb, createOrg } from './helpers.js';

/** OMCP-1201: a private connector, its versions and capabilities are invisible to every other org. */
const db = appDb();
const u = randomUUID().slice(0, 8);
const slugs = { priv: `x_priv_${u}`, pub: `pub_${u}` };
const caps = { priv: `${slugs.priv}.data.get`, pub: `${slugs.pub}.data.get` };
let orgA: string;
let orgB: string;
let privConnector: string;
let privVersion: string;

async function seed(
  slug: string,
  capability: string,
  owner: string | null,
  visibility: 'private' | 'public',
) {
  return withSystem(db, 'test: seed catalog', async (tx) => {
    const provider = await tx.provider.create({ data: { slug, name: slug } });
    const connector = await tx.connector.create({
      data: {
        slug,
        providerId: provider.id,
        adapter: 'http-manifest',
        ownerOrgId: owner,
        visibility,
      },
    });
    const version = await tx.connectorVersion.create({
      data: {
        connectorId: connector.id,
        version: 1,
        manifest: {},
        manifestHash: randomUUID(),
        status: 'published',
      },
    });
    await tx.capability.create({
      data: {
        capabilityId: capability,
        connectorVersionId: version.id,
        providerSlug: slug,
        title: 'Get data',
        summary: 'Catalog visibility test capability.',
        tags: [],
        inputSchema: {},
      },
    });
    return { connectorId: connector.id, versionId: version.id };
  });
}

beforeAll(async () => {
  orgA = await createOrg(db, 'CatA');
  orgB = await createOrg(db, 'CatB');
  const priv = await seed(slugs.priv, caps.priv, orgA, 'private');
  privConnector = priv.connectorId;
  privVersion = priv.versionId;
  await seed(slugs.pub, caps.pub, null, 'public');
});
afterAll(() => db.$disconnect());

const mine = { slug: { in: [slugs.priv, slugs.pub] } };

describe('catalog visibility RLS (OMCP-1201)', () => {
  it('without an org context only public connectors are visible', async () => {
    const rows = await db.connector.findMany({ where: mine });
    expect(rows.map((r) => r.slug)).toEqual([slugs.pub]);
    expect(await db.capability.count({ where: { capabilityId: caps.priv } })).toBe(0);
    expect(await db.connectorVersion.count({ where: { id: privVersion } })).toBe(0);
  });

  it('the owner sees the private connector, its version and its capability', async () => {
    const r = await withOrg(db, orgA, async (tx) => ({
      connectors: (await tx.connector.findMany({ where: mine })).map((c) => c.slug).sort(),
      versions: await tx.connectorVersion.count({ where: { id: privVersion } }),
      capabilities: await tx.capability.count({ where: { capabilityId: caps.priv } }),
    }));
    expect(r.connectors).toEqual([slugs.priv, slugs.pub].sort());
    expect(r).toMatchObject({ versions: 1, capabilities: 1 });
  });

  it('another org sees neither the connector nor, through the side door, its version or capability', async () => {
    const r = await withOrg(db, orgB, async (tx) => ({
      connectors: (await tx.connector.findMany({ where: mine })).map((c) => c.slug),
      versions: await tx.connectorVersion.count({ where: { id: privVersion } }),
      capabilities: await tx.capability.count({ where: { capabilityId: caps.priv } }),
      publicCaps: await tx.capability.count({ where: { capabilityId: caps.pub } }),
      raw: (
        await tx.$queryRaw<
          { n: bigint }[]
        >`SELECT count(*)::bigint AS n FROM "Capability" WHERE "capabilityId" = ${caps.priv}`
      )[0]!.n,
    }));
    expect(r.connectors).toEqual([slugs.pub]);
    expect(r).toMatchObject({ versions: 0, capabilities: 0, publicCaps: 1, raw: 0n });
  });

  it('another org cannot change or delete it, nor forge ownership', async () => {
    await withOrg(db, orgB, async (tx) => {
      expect(
        (await tx.connector.updateMany({ where: { id: privConnector }, data: { adapter: 'evil' } }))
          .count,
      ).toBe(0);
      expect((await tx.connector.deleteMany({ where: { id: privConnector } })).count).toBe(0);
      expect(
        (
          await tx.connectorVersion.updateMany({
            where: { id: privVersion },
            data: { status: 'rejected' },
          })
        ).count,
      ).toBe(0);
    });
    const intact = await withSystem(db, 'test: read back', (tx) =>
      tx.connector.findUnique({ where: { id: privConnector } }),
    );
    expect(intact).toMatchObject({ adapter: 'http-manifest', ownerOrgId: orgA });

    // Writes need the owning org context (or the control-plane bypass): B cannot create rows owned by A, and
    // cannot create a "platform" (ownerless) connector either.
    for (const owner of [orgA, null]) {
      await expect(
        withOrg(db, orgB, async (tx) => {
          const p = await tx.provider.create({
            data: { slug: `f_${randomUUID().slice(0, 8)}`, name: 'forged' },
          });
          return tx.connector.create({
            data: {
              slug: `f_${randomUUID().slice(0, 8)}`,
              providerId: p.id,
              adapter: 'x',
              ownerOrgId: owner,
            },
          });
        }),
      ).rejects.toThrow();
    }
  });

  it('a private connector must have an owner (constraint)', async () => {
    await expect(
      withSystem(db, 'test: ownerless private', async (tx) => {
        const p = await tx.provider.create({
          data: { slug: `o_${randomUUID().slice(0, 8)}`, name: 'x' },
        });
        return tx.connector.create({
          data: {
            slug: `o_${randomUUID().slice(0, 8)}`,
            providerId: p.id,
            adapter: 'x',
            visibility: 'private',
          },
        });
      }),
    ).rejects.toThrow();
  });

  it('the control plane (system bypass) sees everything', async () => {
    const all = await withSystem(db, 'test: all', (tx) => tx.connector.findMany({ where: mine }));
    expect(all.map((c) => c.slug).sort()).toEqual([slugs.priv, slugs.pub].sort());
  });
});
