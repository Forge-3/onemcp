import { afterAll, describe, expect, it } from 'vitest';
import { appendAudit, verifyAuditChain, withSystem } from '../src/index.js';
import { adminDb, appDb } from './helpers.js';

const db = appDb();
const admin = adminDb();
afterAll(async () => {
  await db.$disconnect();
  await admin.$disconnect();
});

describe('audit hash chain (OMCP-901)', () => {
  it('appends and verifies', async () => {
    await withSystem(db, 't', (tx) =>
      appendAudit(tx, { orgId: null, actor: 'test', action: 'a.one', payload: { x: 1 } }),
    );
    await withSystem(db, 't', (tx) =>
      appendAudit(tx, { orgId: null, actor: 'test', action: 'a.two', payload: { y: 2n } }),
    );
    const r = await withSystem(db, 't', (tx) => verifyAuditChain(tx));
    expect(r.ok).toBe(true);
    expect(r.checked).toBeGreaterThanOrEqual(2);
  });

  it('forbids mutation for the app role', async () => {
    await expect(
      withSystem(db, 't', (tx) => tx.$executeRaw`UPDATE "AuditEvent" SET "actor" = 'x'`),
    ).rejects.toThrow();
  });

  it('detects tampering by a privileged actor', async () => {
    const { seq } = await withSystem(db, 't', (tx) =>
      appendAudit(tx, { orgId: null, actor: 'test', action: 'a.tamper', payload: { amount: '1' } }),
    );
    // Simulate a DBA bypassing the trigger.
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "AuditEvent" DISABLE TRIGGER audit_append_only');
      await tx.$executeRaw`UPDATE "AuditEvent" SET "payload" = '{"amount":"1000"}'::jsonb WHERE "seq" = ${seq}`;
      await tx.$executeRawUnsafe('ALTER TABLE "AuditEvent" ENABLE TRIGGER audit_append_only');
    });
    const r = await withSystem(db, 't', (tx) => verifyAuditChain(tx));
    expect(r.ok).toBe(false);
    expect(r.brokenAtSeq).toBe(seq);
    // Restore so the shared chain stays valid for other suites.
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "AuditEvent" DISABLE TRIGGER audit_append_only');
      await tx.$executeRaw`UPDATE "AuditEvent" SET "payload" = '{"amount":"1"}'::jsonb WHERE "seq" = ${seq}`;
      await tx.$executeRawUnsafe('ALTER TABLE "AuditEvent" ENABLE TRIGGER audit_append_only');
    });
    expect((await withSystem(db, 't', (tx) => verifyAuditChain(tx))).ok).toBe(true);
  });
});
