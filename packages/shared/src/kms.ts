import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Envelope encryption for credentials (BYOK + platform): a random 256-bit DEK per secret encrypts the
 * secret (AES-256-GCM); the DEK is wrapped by a KEK held by a KMS provider. Only the wrapped DEK is stored.
 */
export interface KmsProvider {
  readonly name: string;
  readonly keyId: string;
  wrapKey(dek: Buffer): Promise<Buffer>;
  unwrapKey(wrapped: Buffer, keyId: string): Promise<Buffer>;
}

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  dekWrapped: Buffer;
  kmsProvider: string;
  kmsKeyId: string;
}

/** Dev/on-prem KMS: KEK from `KMS_LOCAL_MASTER_KEY` (base64, 32 bytes). Wrapped DEK = iv|tag|ct. */
export class LocalKms implements KmsProvider {
  readonly name = 'local';
  readonly keyId: string;
  private readonly kek: Buffer;

  constructor(masterKeyB64: string, keyId = 'local-v1') {
    const kek = Buffer.from(masterKeyB64, 'base64');
    if (kek.length !== 32) throw new Error('KMS_LOCAL_MASTER_KEY must be 32 bytes (base64)');
    this.kek = kek;
    this.keyId = keyId;
  }

  async wrapKey(dek: Buffer): Promise<Buffer> {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.kek, iv);
    const ct = Buffer.concat([c.update(dek), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]);
  }

  async unwrapKey(wrapped: Buffer, keyId: string): Promise<Buffer> {
    if (keyId !== this.keyId) throw new Error(`Unknown KEK ${keyId}`);
    const iv = wrapped.subarray(0, 12);
    const tag = wrapped.subarray(12, 28);
    const d = createDecipheriv('aes-256-gcm', this.kek, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(wrapped.subarray(28)), d.final()]);
  }
}

/** Cloud KMS providers are wired behind the same interface; adapters land with the cloud deployment (F9). */
export class UnconfiguredKms implements KmsProvider {
  readonly keyId = 'unconfigured';
  constructor(readonly name: 'aws-kms' | 'gcp-kms' | 'vault') {}
  async wrapKey(): Promise<Buffer> {
    throw new Error(`KMS provider ${this.name} is not configured in this build`);
  }
  async unwrapKey(): Promise<Buffer> {
    throw new Error(`KMS provider ${this.name} is not configured in this build`);
  }
}

export function createKms(env: {
  KMS_PROVIDER?: string | undefined;
  KMS_LOCAL_MASTER_KEY?: string | undefined;
}): KmsProvider {
  const provider = env.KMS_PROVIDER ?? 'local';
  if (provider === 'local') {
    if (!env.KMS_LOCAL_MASTER_KEY)
      throw new Error('KMS_LOCAL_MASTER_KEY is required for KMS_PROVIDER=local');
    return new LocalKms(env.KMS_LOCAL_MASTER_KEY);
  }
  if (provider === 'aws-kms' || provider === 'gcp-kms' || provider === 'vault')
    return new UnconfiguredKms(provider);
  throw new Error(`Unknown KMS_PROVIDER ${provider}`);
}

export async function encryptSecret(kms: KmsProvider, plaintext: string): Promise<EncryptedSecret> {
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', dek, iv);
  const ciphertext = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  const authTag = c.getAuthTag();
  const dekWrapped = await kms.wrapKey(dek);
  dek.fill(0);
  return { ciphertext, iv, authTag, dekWrapped, kmsProvider: kms.name, kmsKeyId: kms.keyId };
}

export async function decryptSecret(
  kms: KmsProvider,
  s: {
    ciphertext: Uint8Array;
    iv: Uint8Array;
    authTag: Uint8Array;
    dekWrapped: Uint8Array;
    kmsKeyId: string;
  },
): Promise<string> {
  const dek = await kms.unwrapKey(Buffer.from(s.dekWrapped), s.kmsKeyId);
  try {
    const d = createDecipheriv('aes-256-gcm', dek, Buffer.from(s.iv));
    d.setAuthTag(Buffer.from(s.authTag));
    return Buffer.concat([d.update(Buffer.from(s.ciphertext)), d.final()]).toString('utf8');
  } finally {
    dek.fill(0);
  }
}
