import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const prodEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://app@db/onemcp',
  REDIS_URL: 'redis://redis:6379',
  API_KEY_PEPPER: randomBytes(32).toString('base64url'),
  KMS_LOCAL_MASTER_KEY: randomBytes(32).toString('base64'),
  GATEWAY_PUBLIC_URL: 'https://mcp.example.com',
  API_PUBLIC_URL: 'https://api.example.com',
  WEB_PUBLIC_URL: 'https://app.example.com',
});

describe('gateway production config', () => {
  it('starts with random secrets and https URLs', () => {
    expect(loadConfig(prodEnv()).NODE_ENV).toBe('production');
  });

  it('refuses development pepper, KMS key and http URLs', () => {
    expect(() =>
      loadConfig({ ...prodEnv(), API_KEY_PEPPER: 'change-me-change-me-change-me-change-me' }),
    ).toThrow(/API_KEY_PEPPER/);
    expect(() => loadConfig({ ...prodEnv(), KMS_LOCAL_MASTER_KEY: undefined })).toThrow(
      /KMS_LOCAL_MASTER_KEY/,
    );
    expect(() =>
      loadConfig({ ...prodEnv(), GATEWAY_PUBLIC_URL: 'http://mcp.example.com' }),
    ).toThrow(/GATEWAY_PUBLIC_URL/);
  });

  it('still refuses private egress and plain-http upstreams', () => {
    expect(() => loadConfig({ ...prodEnv(), EGRESS_ALLOW_PRIVATE: 'localhost:9999' })).toThrow(
      /EGRESS_ALLOW_PRIVATE/,
    );
    expect(() => loadConfig({ ...prodEnv(), EGRESS_ALLOW_HTTP: 'true' })).toThrow(
      /EGRESS_ALLOW_HTTP/,
    );
  });
});
