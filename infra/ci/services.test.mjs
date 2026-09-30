import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
function fixture(failRedis = false) {
  const dir = mkdtempSync(join(tmpdir(), 'onemcp-ci-test-'));
  const log = join(dir, 'calls.jsonl');
  writeFileSync(log, '');
  const docker = join(dir, 'docker');
  writeFileSync(
    docker,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.SERVICE_TEST_LOG, JSON.stringify({ args, config: process.env.DOCKER_CONFIG }) + '\\n');
if (args[0] === 'run') {
  if (args.at(-1) === 'redis:7-alpine' && process.env.FAIL_REDIS === '1') process.exit(1);
  console.log(args.at(-1) === 'redis:7-alpine' ? 'redis-id' : 'pg-id');
} else if (args[0] === 'inspect') console.log('healthy');
else if (args[0] === 'port') console.log('127.0.0.1:' + (args[1] === 'pg-id' ? '34567' : '34568'));
else if (args[0] === 'ps') {
  if (!args.includes('label=io.onemcp.ci.run=test-1-check')) process.exit(2);
  console.log(process.env.FAIL_REDIS === '1' ? 'pg-id' : 'pg-id\\nredis-id');
}
`,
  );
  chmodSync(docker, 0o700);
  const node = join(dir, 'node');
  writeFileSync(node, '#!/bin/sh\ncat >/dev/null\n');
  chmodSync(node, 0o700);
  const envFile = join(dir, 'job.env');
  writeFileSync(envFile, '');
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    DOCKER_CONFIG: join(dir, 'config'),
    CI_SERVICE_TAG: 'test-1-check',
    GITHUB_ENV: envFile,
    SERVICE_TEST_LOG: log,
    FAIL_REDIS: failRedis ? '1' : '0',
  };
  const run = (action, extra = {}) =>
    execFileSync('bash', ['infra/ci/services.sh', action], {
      cwd: root,
      env: { ...env, ...extra },
      stdio: 'pipe',
    });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  return { env, envFile, calls, run };
}

test('starts isolated services with dynamic loopback ports and keeps RLS initialization', () => {
  const f = fixture();
  f.run('start');
  assert.deepEqual(JSON.parse(readFileSync(join(f.env.DOCKER_CONFIG, 'config.json'), 'utf8')), {
    auths: {},
  });
  const env = readFileSync(f.envFile, 'utf8');
  assert.match(env, /TEST_DATABASE_URL=.*127\.0\.0\.1:34567\/onemcp_test/);
  assert.match(env, /TEST_REDIS_URL=redis:\/\/127\.0\.0\.1:34568\/1/);
  for (const call of f.calls()) assert.equal(call.config, f.env.DOCKER_CONFIG);
  const runs = f.calls().filter((c) => c.args[0] === 'run');
  assert.equal(runs.length, 2);
  assert(runs.every((c) => c.args.includes('io.onemcp.ci.run=test-1-check')));
  assert(runs.some((c) => c.args.includes('127.0.0.1::5432')));
  assert(runs.some((c) => c.args.includes('pg_isready -h 127.0.0.1 -U onemcp -d onemcp')));
  assert(runs.some((c) => c.args.includes('127.0.0.1::6379')));
  assert(f.calls().some((c) => c.args[0] === 'exec' && c.args.includes('ON_ERROR_STOP=1')));
  assert(!f.calls().some((c) => c.args[0] === 'rm'));
});

test('cleanup removes only containers carrying this job label', () => {
  const f = fixture();
  f.run('stop');
  assert.deepEqual(
    f
      .calls()
      .filter((c) => c.args[0] === 'rm')
      .map((c) => c.args),
    [
      ['rm', '-f', 'pg-id'],
      ['rm', '-f', 'redis-id'],
    ],
  );
  assert(!f.calls().some((c) => c.args.includes('prune')));
});

test('partial startup failure cleans up its own container and does not publish endpoints', () => {
  const f = fixture(true);
  assert.throws(() => f.run('start'));
  assert.equal(readFileSync(f.envFile, 'utf8'), '');
  assert.deepEqual(
    f
      .calls()
      .filter((c) => c.args[0] === 'rm')
      .map((c) => c.args),
    [['rm', '-f', 'pg-id']],
  );
});

test('invalid tags fail before any Docker command', () => {
  const f = fixture();
  assert.throws(() => f.run('stop', { CI_SERVICE_TAG: 'bad;tag' }));
  assert.equal(f.calls().length, 0);
});
