import { verifyPassword } from '@onemcp/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { bootstrapPlatform, orgSlug } from '../src/bootstrap.js';
import { withSystem } from '../src/index.js';
import { appDb } from './helpers.js';

const db = appDb();
afterAll(async () => {
  await db.$disconnect();
});

const email = `ops-${Date.now()}@example.com`;
const org = `Pilot Org ${Date.now()}`;
const user = () => withSystem(db, 't', (tx) => tx.user.findUniqueOrThrow({ where: { email } }));

describe('production bootstrap (OMCP-1104)', () => {
  it('creates the platform admin, org, owner membership and policy, with a generated password', async () => {
    const r = await bootstrapPlatform(db, { email: email.toUpperCase(), orgName: org });
    expect(r).toMatchObject({ createdUser: true, createdOrg: true });
    expect(r.generatedPassword).toMatch(/^[\w-]{24}$/);
    const u = await user();
    expect(u.isPlatformAdmin).toBe(true);
    expect(await verifyPassword(r.generatedPassword!, u.passwordHash!)).toBe(true);
    const m = await withSystem(db, 't', (tx) =>
      tx.membership.findMany({ where: { userId: u.id }, include: { org: true } }),
    );
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ role: 'owner', org: { slug: orgSlug(org) } });
    const policy = await withSystem(db, 't', (tx) =>
      tx.policy.findFirst({ where: { orgId: r.orgId } }),
    );
    expect(policy).not.toBeNull();
  });

  it('is idempotent and keeps the password unless reset is requested', async () => {
    const before = (await user()).passwordHash;
    const again = await bootstrapPlatform(db, { email, orgName: org });
    expect(again).toMatchObject({ createdUser: false, createdOrg: false });
    expect(again.generatedPassword).toBeUndefined();
    expect((await user()).passwordHash).toBe(before);

    const reset = await bootstrapPlatform(db, {
      email,
      orgName: org,
      password: 'a-long-operator-password',
      resetPassword: true,
    });
    expect(reset.generatedPassword).toBeUndefined();
    expect(await verifyPassword('a-long-operator-password', (await user()).passwordHash!)).toBe(
      true,
    );
  });

  it('rejects short passwords and invalid input without touching the database', async () => {
    await expect(
      bootstrapPlatform(db, { email: 'x@example.com', orgName: 'Org', password: 'short' }),
    ).rejects.toThrow(/at least 12/);
    await expect(bootstrapPlatform(db, { email: 'not-an-email', orgName: 'Org' })).rejects.toThrow(
      /email/,
    );
    const u = await withSystem(db, 't', (tx) =>
      tx.user.findUnique({ where: { email: 'x@example.com' } }),
    );
    expect(u).toBeNull();
  });

  it('records an audit event without secrets', async () => {
    const ev = await withSystem(db, 't', (tx) =>
      tx.auditEvent.findFirst({
        where: { action: 'platform.bootstrap' },
        orderBy: { seq: 'desc' },
      }),
    );
    expect(ev).not.toBeNull();
    expect(JSON.stringify(ev!.payload)).not.toMatch(/password"\s*:\s*"/);
  });
});
