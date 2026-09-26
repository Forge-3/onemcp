import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { TEST_ENV } from './test-env.ts';

/** Vitest globalSetup: create + migrate the test database once per run. */
export default async function setup(): Promise<void> {
  const admin = new URL(TEST_ENV.DATABASE_ADMIN_URL);
  const dbName = admin.pathname.slice(1);
  const maintenance = new URL(admin);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  await client.end();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: resolve(import.meta.dirname, '../packages/db'),
    env: {
      ...process.env,
      DATABASE_ADMIN_URL: TEST_ENV.DATABASE_ADMIN_URL,
      DATABASE_URL: TEST_ENV.DATABASE_ADMIN_URL,
    },
    stdio: 'pipe',
  });
}
