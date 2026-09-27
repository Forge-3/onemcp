import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createKms, decryptSecret, encryptSecret, LocalKms } from './kms.js';

const kms = new LocalKms(randomBytes(32).toString('base64'));

describe('envelope encryption (OMCP-505)', () => {
  it('round-trips and never stores plaintext', async () => {
    const enc = await encryptSecret(kms, 'sk-very-secret-123');
    expect(enc.ciphertext.toString('utf8')).not.toContain('secret');
    expect(enc.dekWrapped.length).toBeGreaterThan(32);
    expect(await decryptSecret(kms, enc)).toBe('sk-very-secret-123');
  });

  it('detects tampering (GCM auth tag)', async () => {
    const enc = await encryptSecret(kms, 'abc');
    enc.ciphertext[0]! ^= 0xff;
    await expect(decryptSecret(kms, enc)).rejects.toThrow();
  });

  it('cannot decrypt with another KEK', async () => {
    const enc = await encryptSecret(kms, 'abc');
    const other = new LocalKms(randomBytes(32).toString('base64'));
    await expect(decryptSecret(other, enc)).rejects.toThrow();
  });

  it('validates configuration', () => {
    expect(() => createKms({ KMS_PROVIDER: 'local' })).toThrow(/MASTER_KEY/);
    expect(() => createKms({ KMS_PROVIDER: 'local', KMS_LOCAL_MASTER_KEY: 'c2hvcnQ=' })).toThrow(
      /32 bytes/,
    );
    expect(createKms({ KMS_PROVIDER: 'vault' }).name).toBe('vault');
  });
});
