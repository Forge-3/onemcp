/**
 * Production configuration guard shared by api and gateway (ADR-0011): with NODE_ENV=production the
 * services refuse to start on development defaults. Returns issues; callers add them to their zod schema.
 */

export interface ConfigIssue {
  path: string;
  message: string;
}

/**
 * Placeholder markers used in .env.example, docker-compose.yml and the test env. Matched
 * case-sensitively and long enough that a random base64url secret cannot contain one by chance.
 */
const DEV_MARKERS = ['change-me', 'dev-only', 'test-pepper', 'test-jwt-secret'];
/** docker-compose.yml fallback KEK (base64 of "dev-only-key-dev-only-key-32byte"). */
const DEV_KMS_KEYS = new Set(['ZGV2LW9ubHkta2V5LWRldi1vbmx5LWtleS0zMmJ5dGU=']);
const MIN_SECRET_LENGTH = 32;

function secretIssue(path: string, value: string | undefined): ConfigIssue | null {
  if (!value) return { path, message: 'required in production' };
  if (DEV_MARKERS.some((m) => value.includes(m))) {
    return { path, message: 'development placeholder; generate a random value' };
  }
  if (value.length < MIN_SECRET_LENGTH) {
    return { path, message: `must be at least ${MIN_SECRET_LENGTH} characters in production` };
  }
  if (new Set(value).size < 8) return { path, message: 'not random enough' };
  return null;
}

function kmsKeyIssue(value: string | undefined): ConfigIssue | null {
  const path = 'KMS_LOCAL_MASTER_KEY';
  if (!value) return { path, message: 'required in production when KMS_PROVIDER=local' };
  if (DEV_KMS_KEYS.has(value)) return { path, message: 'development key; generate a random one' };
  const raw = Buffer.from(value, 'base64');
  if (raw.length !== 32) return { path, message: 'must be 32 random bytes, base64-encoded' };
  if (new Set(raw).size < 8) return { path, message: 'not random enough' };
  return null;
}

function httpsIssue(path: string, value: string | undefined): ConfigIssue | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { path, message: 'must be a URL' };
  }
  if (url.protocol !== 'https:') return { path, message: 'must use https:// in production' };
  return null;
}

export interface ProductionEnv {
  secrets: Record<string, string | undefined>;
  publicUrls: Record<string, string | undefined>;
  kmsProvider: string;
  kmsLocalMasterKey: string | undefined;
  /** Required when kmsProvider is `vault`. */
  vault?: { addr: string | undefined; token: string | undefined } | undefined;
}

/** `aws-kms` / `gcp-kms` have no adapter in this build: fail at startup, not on the first stored credential. */
function kmsProviderIssues(e: ProductionEnv): (ConfigIssue | null)[] {
  if (e.kmsProvider === 'local') return [kmsKeyIssue(e.kmsLocalMasterKey)];
  if (e.kmsProvider === 'vault')
    return [
      // Optional legacy local key (migration to Vault): it still protects stored secrets, so it must be strong.
      e.kmsLocalMasterKey ? kmsKeyIssue(e.kmsLocalMasterKey) : null,
      e.vault?.addr
        ? httpsIssue('VAULT_ADDR', e.vault.addr)
        : { path: 'VAULT_ADDR', message: 'required in production when KMS_PROVIDER=vault' },
      e.vault?.token
        ? secretIssue('VAULT_TOKEN', e.vault.token)
        : { path: 'VAULT_TOKEN', message: 'required in production when KMS_PROVIDER=vault' },
    ];
  return [
    {
      path: 'KMS_PROVIDER',
      message: `"${e.kmsProvider}" has no adapter in this build; use "vault" or "local"`,
    },
  ];
}

export function productionConfigIssues(e: ProductionEnv): ConfigIssue[] {
  const issues: (ConfigIssue | null)[] = [
    ...Object.entries(e.secrets).map(([k, v]) => secretIssue(k, v)),
    ...Object.entries(e.publicUrls).map(([k, v]) => httpsIssue(k, v)),
    ...kmsProviderIssues(e),
  ];
  return issues.filter((i): i is ConfigIssue => i !== null);
}
