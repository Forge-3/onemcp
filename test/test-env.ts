/**
 * Test environment: separate database (`onemcp_test`) and Redis DB index 1, so tests never touch
 * dev/demo data. Override with TEST_DATABASE_URL / TEST_DATABASE_ADMIN_URL / TEST_REDIS_URL.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));

function withDb(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

const devApp =
  process.env.DATABASE_URL ?? 'postgresql://onemcp_app:onemcp_app@localhost:55432/onemcp';
const devAdmin =
  process.env.DATABASE_ADMIN_URL ?? 'postgresql://onemcp:onemcp@localhost:55432/onemcp';
const devRedis = process.env.REDIS_URL ?? 'redis://localhost:56379';

export const TEST_ENV = {
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? withDb(devApp, 'onemcp_test'),
  DATABASE_ADMIN_URL: process.env.TEST_DATABASE_ADMIN_URL ?? withDb(devAdmin, 'onemcp_test'),
  REDIS_URL: process.env.TEST_REDIS_URL ?? `${devRedis.replace(/\/\d+$/, '')}/1`,
};

export function applyTestEnv(): void {
  Object.assign(process.env, TEST_ENV);
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.API_KEY_PEPPER ??= 'test-pepper-test-pepper-test-pepper';
  process.env.KMS_LOCAL_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');
  process.env.AUTH_JWT_SECRET ||= 'test-jwt-secret-test-jwt-secret-000';
}
