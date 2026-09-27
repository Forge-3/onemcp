import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import pg from 'pg';
import { TEST_ENV } from './test-env.ts';

const root = resolve(import.meta.dirname, '..');
const CONTAINER_PREFIX = 'onemcp-test-';

/** Containers started by this run (stopped again in teardown or on setup failure). */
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
  return execFileSync('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], input })
    .toString()
    .trim();
}

function dockerAvailable(): boolean {
  try {
    docker(['info', '--format', '{{.ServerVersion}}']);
    return true;
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Remove test containers left behind by runs whose process is gone (crash, killed CI job). */
function sweepStale(): void {
  const names = docker([
    'ps',
    '-a',
    '--filter',
    `name=${CONTAINER_PREFIX}`,
    '--format',
    '{{.Names}}',
  ]);
  for (const name of names.split('\n').filter(Boolean)) {
    const pid = Number(/-(\d+)$/.exec(name)?.[1]);
    if (pid && !pidAlive(pid)) {
      try {
        docker(['rm', '-f', name]);
      } catch {
        // raced with another cleanup
      }
    }
  }
}

function stopStarted(): void {
  for (const name of started.splice(0)) {
    try {
      docker(['rm', '-f', name]);
    } catch {
      // already gone
    }
  }
}

/** Start a container with the given port published on a free loopback port; returns that port. */
function runContainer(kind: 'pg' | 'redis', image: string, containerPort: number, extra: string[]) {
  const name = `${CONTAINER_PREFIX}${kind}-${process.pid}`;
  docker([
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '-p',
    `127.0.0.1::${containerPort}`,
    ...extra,
    image,
  ]);
  started.push(name);
  const mapping = docker(['port', name, `${containerPort}/tcp`]).split('\n')[0] ?? '';
  const port = mapping.slice(mapping.lastIndexOf(':') + 1);
  if (!/^\d+$/.test(port)) throw new Error(`test infra: cannot read published port of ${name}`);
  return { name, port };
}

function withPort(url: string, port: string): string {
  const u = new URL(url);
  u.hostname = '127.0.0.1';
  u.port = port;
  return u.toString();
}

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`test infra: ${what} did not become ready within ${timeoutMs / 1000}s`);
}

async function canQuery(adminUrl: string): Promise<boolean> {
  const url = new URL(adminUrl);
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
 * containers), start throwaway containers on free loopback ports and point the test env at them
 * (TEST_* variables are inherited by the Vitest workers). Disable with ONEMCP_TEST_DOCKER=0.
 */
async function ensureInfra(): Promise<typeof TEST_ENV> {
  const env = { ...TEST_ENV };
  const useDocker = process.env.ONEMCP_TEST_DOCKER !== '0' && dockerAvailable();
  // Sweep first: a leftover container may be what currently answers on the configured ports.
  if (useDocker) sweepStale();
  const pgUp = await canQuery(env.DATABASE_ADMIN_URL);
  const redisUp = await reachable(env.REDIS_URL);
  if (pgUp && redisUp) return env;
  if (!useDocker) {
    const missing = [!pgUp && 'Postgres', !redisUp && 'Redis'].filter(Boolean).join(' and ');
    throw new Error(
      `test infra: ${missing} not reachable and Docker is unavailable — run \`pnpm infra:up\` or set TEST_DATABASE_ADMIN_URL / TEST_REDIS_URL`,
    );
  }
  if (!pgUp) {
    const { name, port } = runContainer('pg', 'pgvector/pgvector:pg17', 5432, [
      '-e', 'POSTGRES_USER=onemcp', '-e', 'POSTGRES_PASSWORD=onemcp', '-e', 'POSTGRES_DB=onemcp',
    ]); // prettier-ignore
    env.DATABASE_ADMIN_URL = withPort(env.DATABASE_ADMIN_URL, port);
    env.DATABASE_URL = withPort(env.DATABASE_URL, port);
    await waitFor(() => canQuery(env.DATABASE_ADMIN_URL), 'Postgres container');
    // Same bootstrap as the compose init script: extensions + the non-owner app role (RLS).
    docker(
      ['exec', '-i', name, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'onemcp', '-d', 'onemcp'],
      readFileSync(resolve(root, 'infra/postgres/init.sql'), 'utf8'),
    );
  }
  if (!redisUp) {
    const { port } = runContainer('redis', 'redis:7-alpine', 6379, []);
    env.REDIS_URL = withPort(env.REDIS_URL, port);
    await waitFor(() => reachable(env.REDIS_URL), 'Redis container');
  }
  process.env.TEST_DATABASE_ADMIN_URL = env.DATABASE_ADMIN_URL;
  process.env.TEST_DATABASE_URL = env.DATABASE_URL;
  process.env.TEST_REDIS_URL = env.REDIS_URL;
  return env;
}

async function prepareDatabase(env: typeof TEST_ENV): Promise<void> {
  const admin = new URL(env.DATABASE_ADMIN_URL);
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
      DATABASE_ADMIN_URL: env.DATABASE_ADMIN_URL,
      DATABASE_URL: env.DATABASE_ADMIN_URL,
    },
    stdio: 'pipe',
  });
}

/** Vitest globalSetup: make sure test infra is up, then create + migrate the test database. */
export default async function setup(): Promise<() => void> {
  try {
    await prepareDatabase(await ensureInfra());
  } catch (err) {
    stopStarted();
    throw err;
  }
  return stopStarted;
}
