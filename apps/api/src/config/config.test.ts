import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminMfaRequired, loadConfig } from './config.js';

const prodEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://app@db/onemcp',
  REDIS_URL: 'redis://redis:6379',
  AUTH_JWT_SECRET: randomBytes(32).toString('base64url'),
  API_KEY_PEPPER: randomBytes(32).toString('base64url'),
  KMS_LOCAL_MASTER_KEY: randomBytes(32).toString('base64'),
  API_PUBLIC_URL: 'https://api.example.com',
  WEB_PUBLIC_URL: 'https://app.example.com',
  GATEWAY_PUBLIC_URL: 'https://mcp.example.com',
  MAIL_TRANSPORT: 'smtp',
  SMTP_URL: 'smtps://user:pass@smtp.example.com:465',
  MAIL_FROM: 'onemcp <no-reply@example.com>',
});

describe('api production config', () => {
  it('requires admin MFA in production and rejects disabling it', () => {
    expect(adminMfaRequired(loadConfig(prodEnv()))).toBe(true);
    expect(() => loadConfig({ ...prodEnv(), ADMIN_MFA_REQUIRED: 'false' })).toThrow(
      /ADMIN_MFA_REQUIRED/,
    );
    expect(adminMfaRequired(loadConfig({ ...prodEnv(), NODE_ENV: 'test' }))).toBe(false);
  });

  it('starts with random secrets and https URLs', () => {
    expect(loadConfig(prodEnv()).NODE_ENV).toBe('production');
  });

  it('refuses the docker-compose development defaults', () => {
    const env = {
      ...prodEnv(),
      AUTH_JWT_SECRET: 'dev-only-secret-change-me-dev-only-secret',
      API_KEY_PEPPER: 'dev-only-pepper-change-me-dev-only-pepper',
      KMS_LOCAL_MASTER_KEY: 'ZGV2LW9ubHkta2V5LWRldi1vbmx5LWtleS0zMmJ5dGU=',
    };
    expect(() => loadConfig(env)).toThrow(/AUTH_JWT_SECRET[\s\S]*API_KEY_PEPPER[\s\S]*KMS/);
  });

  it('refuses http:// public URLs and the demo top-up', () => {
    expect(() => loadConfig({ ...prodEnv(), WEB_PUBLIC_URL: 'http://app.example.com' })).toThrow(
      /WEB_PUBLIC_URL: must use https/,
    );
    expect(() => loadConfig({ ...prodEnv(), BILLING_DEMO_TOPUP: 'true' })).toThrow(
      /BILLING_DEMO_TOPUP/,
    );
  });

  it('needs real outgoing mail: the log transport would leak invitation links', () => {
    expect(() => loadConfig({ ...prodEnv(), MAIL_TRANSPORT: 'log' })).toThrow(/MAIL_TRANSPORT/);
    expect(() => loadConfig({ ...prodEnv(), SMTP_URL: '' })).toThrow(/SMTP_URL: required/);
    expect(() => loadConfig({ ...prodEnv(), MAIL_FROM: 'onemcp <no-reply@localhost>' })).toThrow(
      /MAIL_FROM/,
    );
    expect(() => loadConfig({ ...prodEnv(), MAIL_FROM: 'nobody' })).toThrow(/MAIL_FROM/);
  });

  it('keeps development permissive', () => {
    const env = {
      ...prodEnv(),
      NODE_ENV: 'development',
      AUTH_JWT_SECRET: 'dev-only-secret-change-me-dev-only-secret',
      API_PUBLIC_URL: 'http://localhost:4100',
      MAIL_TRANSPORT: 'log',
    };
    const c = loadConfig(env);
    expect(c.NODE_ENV).toBe('development');
    expect(c.MAIL_TRANSPORT).toBe('log');
  });
});
