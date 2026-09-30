import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  FallbackKms,
  LocalKms,
  type EncryptedSecret,
} from './kms.js';
import { rewrapSecrets, type StoredWrappedKey } from './kms-rewrap.js';

const key = () => randomBytes(32).toString('base64');
const legacy = new LocalKms(key(), 'local-v1');
const target = new LocalKms(key(), 'local-v2');
const both = new FallbackKms(target, [legacy]);

interface Row extends StoredWrappedKey {
  enc: EncryptedSecret;
}
async function rows(n: number): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < n; i++) {
    const enc = await encryptSecret(legacy, `customer-secret-${i}`);
    out.push({
      id: `c${i}`,
      kmsProvider: enc.kmsProvider,
      kmsKeyId: enc.kmsKeyId,
      dekWrapped: enc.dekWrapped,
      enc,
    });
  }
  return out;
}
const store = (rs: Row[]) => {
  const saved: string[] = [];
  return {
    saved,
    save: async (
      id: string,
      next: { dekWrapped: Buffer; kmsProvider: string; kmsKeyId: string },
    ) => {
      const r = rs.find((x) => x.id === id)!;
      Object.assign(r, next);
      r.enc = { ...r.enc, ...next };
      saved.push(id);
    },
  };
};

describe('FallbackKms (OMCP-505)', () => {
  it('wraps with the primary and still unwraps what the legacy KEK wrapped', async () => {
    const old = await encryptSecret(legacy, 'written-before-migration');
    const fresh = await encryptSecret(both, 'written-during-migration');
    expect(fresh.kmsKeyId).toBe('local-v2');
    expect(await decryptSecret(both, old)).toBe('written-before-migration');
    expect(await decryptSecret(both, fresh)).toBe('written-during-migration');
    // Without the legacy key the old one is gone: that is why the legacy key stays until re-wrapping is done.
    await expect(decryptSecret(target, old)).rejects.toThrow(/Unknown KEK/);
    await expect(decryptSecret(both, { ...old, kmsKeyId: 'nobody' })).rejects.toThrow(
      /Unknown KEK/,
    );
  });
});

describe('rewrapSecrets (OMCP-505)', () => {
  it('moves every key to the new KEK; the secrets still decrypt with the new KEK alone', async () => {
    const rs = await rows(5);
    const s = store(rs);
    const r = await rewrapSecrets({ kms: both, rows: rs, save: s.save });
    expect(r).toEqual({ scanned: 5, rewrapped: 5, alreadyCurrent: 0, failed: [] });
    for (const [i, row] of rs.entries()) {
      expect(row.kmsKeyId).toBe('local-v2');
      expect(await decryptSecret(target, row.enc)).toBe(`customer-secret-${i}`);
    }
  });

  it('is idempotent and resumable', async () => {
    const rs = await rows(4);
    const s = store(rs);
    const first = rs.slice(0, 2);
    await rewrapSecrets({ kms: both, rows: first, save: s.save });
    const r = await rewrapSecrets({ kms: both, rows: rs, save: s.save });
    expect(r).toMatchObject({ scanned: 4, rewrapped: 2, alreadyCurrent: 2, failed: [] });
    const again = await rewrapSecrets({ kms: both, rows: rs, save: s.save });
    expect(again).toMatchObject({ rewrapped: 0, alreadyCurrent: 4 });
  });

  it('a dry run reports what it would do and writes nothing', async () => {
    const rs = await rows(3);
    const s = store(rs);
    const r = await rewrapSecrets({ kms: both, rows: rs, save: s.save, dryRun: true });
    expect(r.rewrapped).toBe(3);
    expect(s.saved).toEqual([]);
    expect(rs.every((x) => x.kmsKeyId === 'local-v1')).toBe(true);
  });

  it('one bad row never stops the others and its message carries no key material', async () => {
    const rs = await rows(4);
    rs[1]!.dekWrapped = Buffer.from(randomBytes(60)); // corrupted wrapped key
    rs[2]!.kmsKeyId = 'some-other-kek';
    const s = store(rs);
    const r = await rewrapSecrets({ kms: both, rows: rs, save: s.save });
    expect(r.rewrapped).toBe(2);
    expect(r.failed.map((f) => f.id)).toEqual(['c1', 'c2']);
    expect(r.failed[1]!.reason).toMatch(/Unknown KEK/);
    for (const f of r.failed) {
      expect(f.reason).not.toMatch(/[A-Za-z0-9+/]{40,}/);
      expect(f.reason.length).toBeLessThanOrEqual(120);
    }
    expect(s.saved).toEqual(['c0', 'c3']);
  });

  it('a storage failure on one row is reported and does not mark it done', async () => {
    const rs = await rows(3);
    const s = store(rs);
    const r = await rewrapSecrets({
      kms: both,
      rows: rs,
      save: async (id, next) => {
        if (id === 'c1') throw new Error('connection reset: password=hunter2');
        await s.save(id, next);
      },
    });
    expect(r.rewrapped).toBe(2);
    expect(r.failed).toEqual([{ id: 'c1', reason: 'unwrap or wrap failed' }]); // no leak of the driver message
    expect(rs[1]!.kmsKeyId).toBe('local-v1');
  });

  it('saves only after the new wrapped key round-trips', async () => {
    const rs = await rows(1);
    const s = store(rs);
    // A KEK that wraps fine but unwraps to a different key: writing that would destroy the secret.
    const broken = new FallbackKms(
      {
        name: 'local',
        keyId: 'local-v2',
        wrapKey: (dek) => target.wrapKey(dek),
        unwrapKey: async () => randomBytes(32),
      },
      [legacy],
    );
    const brokenBoth = {
      name: 'local',
      keyId: 'local-v2',
      wrapKey: (d: Buffer) => broken.wrapKey(d),
      // legacy rows unwrap with the real legacy key, the freshly wrapped one comes back wrong
      unwrapKey: (w: Buffer, id: string) =>
        id === 'local-v1' ? legacy.unwrapKey(w, id) : broken.unwrapKey(w, id),
    };
    const r = await rewrapSecrets({ kms: brokenBoth, rows: rs, save: s.save });
    expect(r.failed[0]?.reason).toMatch(/round-trip/);
    expect(s.saved).toEqual([]);
    expect(rs[0]!.kmsKeyId).toBe('local-v1');
    expect(await decryptSecret(legacy, rs[0]!.enc)).toBe('customer-secret-0');
  });
});
