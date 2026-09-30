import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { productionConfigIssues, type ProductionEnv } from './prod-config.js';

const good = (): ProductionEnv => ({
  secrets: {
    AUTH_JWT_SECRET: randomBytes(32).toString('base64url'),
    API_KEY_PEPPER: randomBytes(32).toString('base64url'),
  },
  publicUrls: {
    API_PUBLIC_URL: 'https://api.example.com',
    WEB_PUBLIC_URL: 'https://app.example.com',
    AUTH_ISSUER: undefined,
  },
  kmsProvider: 'local',
  kmsLocalMasterKey: randomBytes(32).toString('base64'),
});

const paths = (e: ProductionEnv) => productionConfigIssues(e).map((i) => i.path);

describe('productionConfigIssues', () => {
  it('accepts random secrets, https URLs and a 32-byte KMS key', () => {
    expect(productionConfigIssues(good())).toEqual([]);
  });

  it.each([
    'change-me-change-me-change-me-change-me',
    'dev-only-secret-change-me-dev-only-secret',
    'test-jwt-secret-test-jwt-secret-000',
  ])('rejects the development placeholder %s', (value) => {
    const e = good();
    e.secrets.AUTH_JWT_SECRET = value;
    expect(paths(e)).toEqual(['AUTH_JWT_SECRET']);
  });

  it('rejects missing, short and low-entropy secrets', () => {
    const e = good();
    e.secrets.AUTH_JWT_SECRET = undefined;
    e.secrets.API_KEY_PEPPER = 'a'.repeat(40);
    expect(paths(e).sort()).toEqual(['API_KEY_PEPPER', 'AUTH_JWT_SECRET']);
    e.secrets.AUTH_JWT_SECRET = randomBytes(8).toString('hex');
    expect(paths(e)).toContain('AUTH_JWT_SECRET');
  });

  it('rejects http:// and malformed public URLs', () => {
    const e = good();
    e.publicUrls.API_PUBLIC_URL = 'http://api.example.com';
    e.publicUrls.AUTH_ISSUER = 'not a url';
    expect(paths(e).sort()).toEqual(['API_PUBLIC_URL', 'AUTH_ISSUER']);
  });

  it('rejects the compose dev KEK, wrong-length and missing local KMS keys', () => {
    const e = good();
    e.kmsLocalMasterKey = 'ZGV2LW9ubHkta2V5LWRldi1vbmx5LWtleS0zMmJ5dGU=';
    expect(paths(e)).toEqual(['KMS_LOCAL_MASTER_KEY']);
    e.kmsLocalMasterKey = randomBytes(16).toString('base64');
    expect(paths(e)).toEqual(['KMS_LOCAL_MASTER_KEY']);
    e.kmsLocalMasterKey = Buffer.alloc(32, 7).toString('base64');
    expect(paths(e)).toEqual(['KMS_LOCAL_MASTER_KEY']);
    e.kmsLocalMasterKey = undefined;
    expect(paths(e)).toEqual(['KMS_LOCAL_MASTER_KEY']);
  });

  it('accepts many random secrets (no false positives from the placeholder markers)', () => {
    for (let i = 0; i < 2000; i++) {
      const e = good();
      expect(productionConfigIssues(e)).toEqual([]);
    }
  });

  it('never echoes secret values in messages', () => {
    const e = good();
    e.secrets.API_KEY_PEPPER = 'change-me-super-secret-value-123456789';
    const text = JSON.stringify(productionConfigIssues(e));
    expect(text).not.toContain('super-secret');
  });

  describe('KMS provider', () => {
    const vault = (over: Partial<NonNullable<ProductionEnv['vault']>> = {}): ProductionEnv => ({
      ...good(),
      kmsProvider: 'vault',
      kmsLocalMasterKey: undefined,
      vault: {
        addr: 'https://vault.internal:8200',
        token: `hvs.${randomBytes(32).toString('base64url')}`,
        ...over,
      },
    });

    it('accepts vault with an https address and a strong token, and needs no local key', () => {
      expect(productionConfigIssues(vault())).toEqual([]);
    });

    it('vault needs its address and token, and the address must be https', () => {
      expect(paths(vault({ addr: undefined }))).toEqual(['VAULT_ADDR']);
      expect(paths(vault({ token: undefined }))).toEqual(['VAULT_TOKEN']);
      expect(paths(vault({ addr: 'http://vault:8200' }))).toEqual(['VAULT_ADDR']);
      expect(paths(vault({ token: 'change-me-change-me-change-me-change-me' }))).toEqual([
        'VAULT_TOKEN',
      ]);
      expect(paths({ ...vault(), vault: undefined })).toEqual(['VAULT_ADDR', 'VAULT_TOKEN']);
    });

    it.each(['aws-kms', 'gcp-kms', 'something-else'])(
      'refuses %s at startup: no adapter in this build',
      (kmsProvider) => {
        expect(paths({ ...good(), kmsProvider })).toEqual(['KMS_PROVIDER']);
      },
    );
  });
});
