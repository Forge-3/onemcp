import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import pg from 'pg';
import { TEST_ENV } from './test-env.ts';

const root = resolve(import.meta.dirname, '..');

/** Containers started by this run (stopped again in teardown). */
const started: string[] = [];

function reachable(url: string, timeoutMs = 1_000): Promise<boolean> {
  const u = new URL(url);
  return new Promise((done) => {
    const socket = connect({ host: u.hostname, port: Number(u.port) });
    const finish = (ok: boolean) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function docker(args: string[], input?: string): string {
  return execFileSync('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], input }).toString();
}

function dockerAvailable(): boolean {
  try {
    docker(['info', '--format', '{{.ServerVersion}}']);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`test infra: ${what} did not become ready within ${timeoutMs / 1000}s`);
}

async function adminCanQuery(): Promise<boolean> {
  const url = new URL(TEST_ENV.DATABASE_ADMIN_URL);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * When Postgres / Redis from TEST_ENV are not reachable (e.g. a CI runner without service
 * containers), start throwaway containers on the same host ports, mirroring docker-compose.yml.
 * Disable with ONEMCP_TEST_DOCKER=0.
 */
async function ensureInfra(): Promise<void> {
  const pgUp = await reachable(TEST_ENV.DATABASE_ADMIN_URL);
  const redisUp = await reachable(TEST_ENV.REDIS_URL);
  if (pgUp && redisUp) return;
  if (process.env.ONEMCP_TEST_DOCKER === '0' || !dockerAvailable()) {
    const missing = [!pgUp && 'Postgres', !redisUp && 'Redis'].filter(Boolean).join(' and ');
    throw new Error(
      `test infra: ${missing} not reachable and Docker is unavailable — run \`pnpm infra:up\` or set TEST_DATABASE_ADMIN_URL / TEST_REDIS_URL`,
    );
  }
  const suffix = `${process.pid}`;
  if (!pgUp) {
    const name = `onemcp-test-pg-${suffix}`;
    const port = new URL(TEST_ENV.DATABASE_ADMIN_URL).port;
    docker([
      'run', '-d', '--rm', '--name', name,
      '-e', 'POSTGRES_USER=onemcp', '-e', 'POSTGRES_PASSWORD=onemcp', '-e', 'POSTGRES_DB=onemcp',
      '-p', `127.0.0.1:${port}:5432`,
      'pgvector/pgvector:pg17',
    ]); // prettier-ignore
    started.push(name);
    await waitFor(adminCanQuery, 'Postgres container');
    // Same bootstrap as the compose init script: extensions + the non-owner app role (RLS).
    docker(
      ['exec', '-i', name, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'onemcp', '-d', 'onemcp'],
      readFileSync(resolve(root, 'infra/postgres/init.sql'), 'utf8'),
    );
  }
  if (!redisUp) {
    const name = `onemcp-test-redis-${suffix}`;
    const port = new URL(TEST_ENV.REDIS_URL).port;
    docker(['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:6379`, 'redis:7-alpine']);
    started.push(name);
    await waitFor(() => reachable(TEST_ENV.REDIS_URL), 'Redis container');
  }
}

/** Vitest globalSetup: make sure test infra is up, then create + migrate the test database. */
export default async function setup(): Promise<() => void> {
  await ensureInfra();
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
    cwd: resolve(root, 'packages/db'),
    env: {
      ...process.env,
      DATABASE_ADMIN_URL: TEST_ENV.DATABASE_ADMIN_URL,
      DATABASE_URL: TEST_ENV.DATABASE_ADMIN_URL,
    },
    stdio: 'pipe',
  });
  return () => {
    for (const name of started) {
      try {
        docker(['stop', name]);
      } catch {
        // already gone
      }
    }
  };
}
