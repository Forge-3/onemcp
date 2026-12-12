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

export interface VaultTransitOptions {
  /** e.g. https://vault.internal:8200 */
  addr: string;
  token: string;
  /** Name of the transit key (the KEK). It never leaves Vault. */
  key?: string;
  /** Mount path of the transit secrets engine. */
  mount?: string;
  /** Vault Enterprise / HCP namespace. */
  namespace?: string;
  timeoutMs?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

/**
 * HashiCorp Vault Transit as the KMS (OMCP-505). The KEK lives in Vault and never reaches this process: the
 * DEK is sent to Vault to be encrypted (`transit/encrypt`) and back to be decrypted (`transit/decrypt`). The
 * wrapped DEK is Vault's own ciphertext (`vault:v<version>:...`), which embeds the key version, so rotating the
 * transit key does not break existing secrets.
 *
 * This talks to the operator-configured Vault address, not to a tenant-supplied host, which is why it does not go
 * through SafeHttpClient (that one blocks private addresses on purpose). Production requires https (prod-config).
 * Errors carry the HTTP status and Vault's messages only: never the token, the DEK or its ciphertext.
 */
export class VaultTransitKms implements KmsProvider {
  readonly name = 'vault';
  readonly keyId: string;
  private readonly base: string;
  private readonly key: string;
  private readonly mount: string;
  private readonly token: string;
  private readonly namespace: string | undefined;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor(o: VaultTransitOptions) {
    let url: URL;
    try {
      url = new URL(o.addr);
    } catch {
      throw new Error('VAULT_ADDR must be a URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new Error('VAULT_ADDR must be http(s)');
    if (!o.token) throw new Error('VAULT_TOKEN is required for KMS_PROVIDER=vault');
    this.key = o.key ?? 'onemcp';
    this.mount = (o.mount ?? 'transit').replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9_-]+$/.test(this.key))
      throw new Error('VAULT_TRANSIT_KEY: letters, digits, _ and -');
    if (!/^[A-Za-z0-9_/-]+$/.test(this.mount)) throw new Error('VAULT_TRANSIT_MOUNT: invalid path');
    this.base = url.origin + url.pathname.replace(/\/+$/, '');
    this.token = o.token;
    this.namespace = o.namespace;
    this.timeoutMs = o.timeoutMs ?? 5000;
    this.doFetch = o.fetch ?? fetch;
    this.keyId = `vault:${this.mount}/${this.key}`;
  }

  private async call(
    op: 'encrypt' | 'decrypt',
    body: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.doFetch(`${this.base}/v1/${this.mount}/${op}/${this.key}`, {
        method: 'POST',
        headers: {
          'x-vault-token': this.token,
          'content-type': 'application/json',
          ...(this.namespace ? { 'x-vault-namespace': this.namespace } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timedOut = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      throw new Error(`Vault transit ${op} ${timedOut ? 'timed out' : 'unreachable'}`, {
        cause: e,
      });
    }
    let json: { data?: Record<string, unknown>; errors?: unknown } = {};
    try {
      json = (await res.json()) as typeof json;
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      const msgs = Array.isArray(json.errors)
        ? json.errors.map(String).join('; ').slice(0, 200)
        : '';
      throw new Error(`Vault transit ${op} failed: HTTP ${res.status}${msgs ? ` (${msgs})` : ''}`);
    }
    if (!json.data || typeof json.data !== 'object')
      throw new Error(`Vault transit ${op} returned an unexpected response`);
    return json.data;
  }

  async wrapKey(dek: Buffer): Promise<Buffer> {
    const d = await this.call('encrypt', { plaintext: dek.toString('base64') });
    if (typeof d.ciphertext !== 'string' || !d.ciphertext.startsWith('vault:'))
      throw new Error('Vault transit encrypt returned an unexpected ciphertext');
    return Buffer.from(d.ciphertext, 'utf8');
  }

  async unwrapKey(wrapped: Buffer, keyId: string): Promise<Buffer> {
    if (keyId !== this.keyId) throw new Error(`Unknown KEK ${keyId}`);
    const d = await this.call('decrypt', { ciphertext: wrapped.toString('utf8') });
    if (typeof d.plaintext !== 'string')
      throw new Error('Vault transit decrypt returned an unexpected response');
    const dek = Buffer.from(d.plaintext, 'base64');
    if (dek.length !== 32)
      throw new Error('Vault transit decrypt returned a key of the wrong size');
    return dek;
  }
}

/**
 * Wraps new keys with `primary` and can still unwrap keys wrapped by `legacy` providers (matched by key id).
 * This is how a deployment moves from the local KEK to Vault without downtime: run with both, re-wrap the stored
 * keys in the background (`rewrapSecrets`), then drop the legacy key.
 */
export class FallbackKms implements KmsProvider {
  readonly name: string;
  readonly keyId: string;

  constructor(
    private readonly primary: KmsProvider,
    private readonly legacy: KmsProvider[],
  ) {
    this.name = primary.name;
    this.keyId = primary.keyId;
  }

  wrapKey(dek: Buffer): Promise<Buffer> {
    return this.primary.wrapKey(dek);
  }

  unwrapKey(wrapped: Buffer, keyId: string): Promise<Buffer> {
    if (keyId === this.primary.keyId) return this.primary.unwrapKey(wrapped, keyId);
    const l = this.legacy.find((k) => k.keyId === keyId);
    if (!l) return Promise.reject(new Error(`Unknown KEK ${keyId}`));
    return l.unwrapKey(wrapped, keyId);
  }
}

/**
 * AWS/GCP KMS adapters are not in this build. Production config refuses these providers at startup, so the
 * error below can only be seen in development, never on the first customer credential.
 */
export class UnconfiguredKms implements KmsProvider {
  readonly keyId = 'unconfigured';
  constructor(readonly name: 'aws-kms' | 'gcp-kms') {}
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
  VAULT_ADDR?: string | undefined;
  VAULT_TOKEN?: string | undefined;
  VAULT_TRANSIT_KEY?: string | undefined;
  VAULT_TRANSIT_MOUNT?: string | undefined;
  VAULT_NAMESPACE?: string | undefined;
}): KmsProvider {
  const provider = env.KMS_PROVIDER ?? 'local';
  if (provider === 'local') {
    if (!env.KMS_LOCAL_MASTER_KEY)
      throw new Error('KMS_LOCAL_MASTER_KEY is required for KMS_PROVIDER=local');
    return new LocalKms(env.KMS_LOCAL_MASTER_KEY);
  }
  if (provider === 'vault') {
    if (!env.VAULT_ADDR) throw new Error('VAULT_ADDR is required for KMS_PROVIDER=vault');
    const vault = new VaultTransitKms({
      addr: env.VAULT_ADDR,
      token: env.VAULT_TOKEN ?? '',
      ...(env.VAULT_TRANSIT_KEY ? { key: env.VAULT_TRANSIT_KEY } : {}),
      ...(env.VAULT_TRANSIT_MOUNT ? { mount: env.VAULT_TRANSIT_MOUNT } : {}),
      ...(env.VAULT_NAMESPACE ? { namespace: env.VAULT_NAMESPACE } : {}),
    });
    // A local key next to Vault means "migrating": secrets wrapped by it still decrypt, new ones go to Vault.
    return env.KMS_LOCAL_MASTER_KEY
      ? new FallbackKms(vault, [new LocalKms(env.KMS_LOCAL_MASTER_KEY)])
      : vault;
  }
  if (provider === 'aws-kms' || provider === 'gcp-kms') return new UnconfiguredKms(provider);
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
