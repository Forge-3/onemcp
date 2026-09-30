/** OMCP-505: moving stored credential keys from the local KEK to Vault Transit without downtime. */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { createDb, withSystem } from '@onemcp/db';
import { createKms, decryptSecret, encryptSecret, LocalKms } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rewrapCredentials, rewrapMfa } from '../src/cli/kms-rewrap.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
const TOKEN = `hvs.${randomBytes(24).toString('base64url')}`;
const kek = randomBytes(32);
let server: Server;
let addr = '';
let calls = 0;

const uniq = randomBytes(4).toString('hex');
// One shared prefix: rows are read back sorted by name, which must stay alpha, beta, gamma.
const NAMES = ['alpha', 'beta', 'gamma'].map((n) => `kmsrewrap-${uniq}-${n}`);
const SECRETS = ['sk-alpha-111', 'sk-beta-222', 'sk-gamma-333'];
const localKey = randomBytes(32).toString('base64');
const legacy = new LocalKms(localKey);

beforeAll(async () => {
  server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      calls++;
      const j = (s: number, o: unknown) => {
        res.writeHead(s, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (req.headers['x-vault-token'] !== TOKEN) return j(403, { errors: ['permission denied'] });
      const body = JSON.parse(b) as { plaintext?: string; ciphertext?: string };
      if (req.url?.includes('/encrypt/')) {
        const iv = randomBytes(12);
        const c = createCipheriv('aes-256-gcm', kek, iv);
        const ct = Buffer.concat([c.update(Buffer.from(body.plaintext!, 'base64')), c.final()]);
        return j(200, {
          data: {
            ciphertext: `vault:v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`,
          },
        });
      }
      const raw = Buffer.from(body.ciphertext!.split(':')[2]!, 'base64');
      const d = createDecipheriv('aes-256-gcm', kek, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return j(200, {
        data: {
          plaintext: Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('base64'),
        },
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  addr = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  for (const [i, sec] of SECRETS.entries()) {
    const e = await encryptSecret(legacy, sec);
    await withSystem(db, 't', (tx) =>
      tx.credential.create({
        data: {
          orgId: null,
          name: NAMES[i]!,
          mode: 'platform',
          ciphertext: new Uint8Array(e.ciphertext),
          iv: new Uint8Array(e.iv),
          authTag: new Uint8Array(e.authTag),
          dekWrapped: new Uint8Array(e.dekWrapped),
          kmsProvider: e.kmsProvider,
          kmsKeyId: e.kmsKeyId,
          last4: sec.slice(-4),
        },
      }),
    );
  }
});
afterAll(async () => {
  await withSystem(db, 't', (tx) => tx.credential.deleteMany({ where: { name: { in: NAMES } } }));
  await db.$disconnect();
  await new Promise<void>((r) => server.close(() => r()));
});

const mine = () =>
  withSystem(db, 't', (tx) =>
    tx.credential.findMany({ where: { name: { in: NAMES } }, orderBy: { name: 'asc' } }),
  );
const migrating = () =>
  createKms({
    KMS_PROVIDER: 'vault',
    VAULT_ADDR: addr,
    VAULT_TOKEN: TOKEN,
    KMS_LOCAL_MASTER_KEY: localKey,
  });

describe('kms rewrap (OMCP-505)', () => {
  it('new credentials go to Vault while old ones still decrypt (no downtime)', async () => {
    const kms = migrating();
    const fresh = await encryptSecret(kms, 'written-during-migration');
    expect(fresh.kmsProvider).toBe('vault');
    expect(await decryptSecret(kms, fresh)).toBe('written-during-migration');
    const [old] = await mine();
    expect(old!.kmsProvider).toBe('local');
    expect(await decryptSecret(kms, old!)).toBe('sk-alpha-111');
  });

  it('a dry run reports the work and changes nothing', async () => {
    const r = await rewrapCredentials(db, migrating(), { dryRun: true, names: NAMES });
    expect(r.failed).toEqual([]);
    expect(r.rewrapped).toBe(3);
    expect((await mine()).every((c) => c.kmsProvider === 'local')).toBe(true);
  });

  it('re-wraps to Vault; the secrets then decrypt with Vault alone; a second run is a no-op', async () => {
    const r = await rewrapCredentials(db, migrating(), { names: NAMES });
    expect(r.failed).toEqual([]);
    const rows = await mine();
    expect(
      rows.every((c) => c.kmsProvider === 'vault' && c.kmsKeyId === 'vault:transit/onemcp'),
    ).toBe(true);

    const vaultOnly = createKms({ KMS_PROVIDER: 'vault', VAULT_ADDR: addr, VAULT_TOKEN: TOKEN });
    expect(await Promise.all(rows.map((c) => decryptSecret(vaultOnly, c)))).toEqual(SECRETS);

    const again = await rewrapCredentials(db, migrating(), { names: NAMES });
    expect(again.rewrapped).toBe(0);
    expect(again.alreadyCurrent).toBe(3);
  });

  it('writes an audit entry with counts only, never key material', async () => {
    const a = await withSystem(db, 't', (tx) =>
      tx.auditEvent.findFirst({ where: { action: 'kms.rewrapped' }, orderBy: { seq: 'desc' } }),
    );
    expect(a).not.toBeNull();
    expect(a!.payload).toMatchObject({ failed: 0 });
    const flat = JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    for (const s of [...SECRETS, TOKEN]) expect(flat).not.toContain(s);
    expect(calls).toBeGreaterThan(0);
  });

  it('a wrong Vault token fails the rows without touching them', async () => {
    const name = `kmsrewrap-${randomBytes(4).toString('hex')}-denied`;
    const e = await encryptSecret(legacy, 'sk-denied-999');
    await withSystem(db, 't', (tx) =>
      tx.credential.create({
        data: {
          orgId: null,
          name,
          mode: 'platform',
          ciphertext: new Uint8Array(e.ciphertext),
          iv: new Uint8Array(e.iv),
          authTag: new Uint8Array(e.authTag),
          dekWrapped: new Uint8Array(e.dekWrapped),
          kmsProvider: e.kmsProvider,
          kmsKeyId: e.kmsKeyId,
        },
      }),
    );
    try {
      const bad = createKms({
        KMS_PROVIDER: 'vault',
        VAULT_ADDR: addr,
        VAULT_TOKEN: 'hvs.wrong',
        KMS_LOCAL_MASTER_KEY: localKey,
      });
      const r = await rewrapCredentials(db, bad, { names: [name] });
      expect(r.failed).toHaveLength(1);
      expect(JSON.stringify(r.failed)).not.toContain('hvs.wrong');
      const row = await withSystem(db, 't', (tx) =>
        tx.credential.findFirstOrThrow({ where: { name } }),
      );
      expect(row.kmsProvider).toBe('local');
      expect(await decryptSecret(legacy, row)).toBe('sk-denied-999');
    } finally {
      await withSystem(db, 't', (tx) => tx.credential.deleteMany({ where: { name } }));
    }
  });
});

describe('MFA KMS migration (OMCP-904)', () => {
  it('migrates enabled and pending secrets, supports dry-run, rejects bad keys and resumes safely', async () => {
    const userIds: string[] = [];
    const originals: Uint8Array[] = [];
    for (const enabled of [true, false]) {
      const encrypted = await encryptSecret(legacy, 'JBSWY3DPEHPK3PXP');
      const user = await withSystem(db, 'mfa rewrap test', async (tx) => {
        const u = await tx.user.create({
          data: {
            email: `mfa-rewrap-${randomBytes(12).toString('hex')}@test.dev`,
            passwordHash: 'unused',
          },
        });
        await tx.userMfa.create({
          data: {
            userId: u.id,
            ...encrypted,
            ciphertext: new Uint8Array(encrypted.ciphertext),
            iv: new Uint8Array(encrypted.iv),
            authTag: new Uint8Array(encrypted.authTag),
            dekWrapped: new Uint8Array(encrypted.dekWrapped),
            enabledAt: enabled ? new Date() : null,
            lastStep: enabled ? 123n : null,
            recoveryHashes: ['hash'],
          },
        });
        return u;
      });
      userIds.push(user.id);
      originals.push(encrypted.ciphertext);
    }
    const rows = () =>
      withSystem(db, 'mfa rewrap test', (tx) =>
        tx.userMfa.findMany({ where: { userId: { in: userIds } } }),
      );
    try {
      const dry = await rewrapMfa(db, migrating(), { userIds, dryRun: true });
      expect(dry.rewrapped).toBe(2);
      expect((await rows()).every((r) => r.kmsProvider === 'local')).toBe(true);
      const bad = createKms({
        KMS_PROVIDER: 'vault',
        VAULT_ADDR: addr,
        VAULT_TOKEN: 'hvs.wrong',
        KMS_LOCAL_MASTER_KEY: localKey,
      });
      expect((await rewrapMfa(db, bad, { userIds })).failed).toHaveLength(2);
      expect((await rows()).every((r) => r.kmsProvider === 'local')).toBe(true);
      const moved = await rewrapMfa(db, migrating(), { userIds });
      expect(moved.failed).toEqual([]);
      expect(moved.rewrapped).toBe(2);
      const vault = createKms({ KMS_PROVIDER: 'vault', VAULT_ADDR: addr, VAULT_TOKEN: TOKEN });
      for (const r of await rows()) {
        expect(r.kmsProvider).toBe('vault');
        expect(await decryptSecret(vault, r)).toBe('JBSWY3DPEHPK3PXP');
        expect(Buffer.from(r.ciphertext)).toEqual(
          Buffer.from(originals[userIds.indexOf(r.userId)]!),
        );
        expect(r.recoveryHashes).toEqual(['hash']);
      }
      expect(await rewrapMfa(db, migrating(), { userIds })).toMatchObject({
        rewrapped: 0,
        alreadyCurrent: 2,
      });
      const audit = await withSystem(db, 'mfa rewrap test', (tx) =>
        tx.auditEvent.findFirst({
          where: { action: 'kms.mfa_rewrapped' },
          orderBy: { seq: 'desc' },
        }),
      );
      expect(audit?.payload).toEqual({ rewrapped: 2, failed: 0 });
    } finally {
      await withSystem(db, 'mfa rewrap test cleanup', (tx) =>
        tx.user.deleteMany({ where: { id: { in: userIds } } }),
      );
    }
  });
});
