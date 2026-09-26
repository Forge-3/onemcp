#!/usr/bin/env node
/**
 * One-time (idempotent) local setup: .env with random secrets, DB migrations, seed data, connector publish.
 *   node scripts/setup.mjs            # uses .env (created from .env.example if missing)
 */
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const run = (cmd, env = {}) => execSync(cmd, { stdio: 'inherit', env: { ...process.env, ...env } });

if (!existsSync('.env')) {
  let env = readFileSync('.env.example', 'utf8');
  const secret = () => randomBytes(32).toString('base64url');
  env = env
    .replace(/^AUTH_JWT_SECRET=.*$/m, `AUTH_JWT_SECRET=${secret()}`)
    .replace(/^API_KEY_PEPPER=.*$/m, `API_KEY_PEPPER=${secret()}`)
    .replace(
      /^KMS_LOCAL_MASTER_KEY=.*$/m,
      `KMS_LOCAL_MASTER_KEY=${randomBytes(32).toString('base64')}`,
    );
  writeFileSync('.env', env);
  console.log('✔ .env created with random secrets');
}
process.loadEnvFile('.env');

console.log('▶ migrations');
run('pnpm --filter @onemcp/db exec prisma migrate deploy');
console.log('▶ seed (demo orgs, users, API key, $25 prepaid)');
run('node packages/db/dist/seed.js');
console.log('▶ publish connectors (dev: auto-approved)');
run('node packages/connector-sdk/dist/cli/main.js publish --all connectors --approve');
console.log('\n✔ Setup done. Start everything with: pnpm demo:start');
