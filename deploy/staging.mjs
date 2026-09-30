import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function bootstrapOperators(env, execute = spawnSync) {
  if (validateStaging(env).length) throw new Error('Incomplete staging configuration');
  for (const index of [1, 2]) {
    const result = execute(
      'docker',
      [
        'compose',
        '--env-file',
        'deploy/.env.staging',
        '-p',
        'onemcp-staging',
        '-f',
        'deploy/compose.prod.yml',
        '-f',
        'deploy/compose.staging.yml',
        'run',
        '--rm',
        '--no-deps',
        '-e',
        'ONEMCP_ADMIN_PASSWORD',
        'api',
        'node',
        'packages/db/dist/bootstrap.js',
        '--email',
        env[`STAGING_ADMIN_${index}_EMAIL`],
        '--org',
        env.STAGING_ORG_NAME,
        '--org-slug',
        'onemcp-staging',
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        encoding: 'utf8',
        env: { ...process.env, ONEMCP_ADMIN_PASSWORD: env[`STAGING_ADMIN_${index}_PASSWORD`] },
      },
    );
    if (result.status !== 0) throw new Error('Operator bootstrap failed');
  }
}

// Return field names only: validation must never disclose credentials.
export function validateStaging(env) {
  const errors = new Set();
  const required = [
    'STAGING_SSH_HOST',
    'STAGING_REMOTE_DIR',
    'STAGING_ORG_NAME',
    'ONEMCP_DOMAIN',
    'ACME_EMAIL',
    'POSTGRES_PASSWORD',
    'ONEMCP_APP_DB_PASSWORD',
    'REDIS_PASSWORD',
    'AUTH_JWT_SECRET',
    'API_KEY_PEPPER',
    'METRICS_TOKEN',
    'SMTP_URL',
    'MAIL_FROM',
    'VAULT_ADDR',
    'VAULT_TOKEN',
    'VAULT_TRANSIT_KEY',
    'STAGING_ADMIN_1_EMAIL',
    'STAGING_ADMIN_2_EMAIL',
    'STAGING_ADMIN_1_PASSWORD',
    'STAGING_ADMIN_2_PASSWORD',
  ];
  for (const key of required) {
    if (!env[key]?.trim() || env[key] === 'GENERATE') errors.add(key);
  }
  if (
    !/^[a-zA-Z0-9.-]+$/.test(env.ONEMCP_DOMAIN ?? '') ||
    (env.ONEMCP_DOMAIN ?? '').endsWith('example.com')
  )
    errors.add('ONEMCP_DOMAIN');
  for (const key of ['ACME_EMAIL', 'STAGING_ADMIN_1_EMAIL', 'STAGING_ADMIN_2_EMAIL']) {
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env[key] ?? '') ||
      (env[key] ?? '').endsWith('@example.com')
    )
      errors.add(key);
  }
  if (env.STAGING_ADMIN_1_EMAIL?.toLowerCase() === env.STAGING_ADMIN_2_EMAIL?.toLowerCase()) {
    errors.add('STAGING_ADMIN_2_EMAIL');
  }
  for (const key of ['STAGING_ADMIN_1_PASSWORD', 'STAGING_ADMIN_2_PASSWORD']) {
    if ((env[key] ?? '').length < 12) errors.add(key);
  }
  for (const key of [
    'POSTGRES_PASSWORD',
    'ONEMCP_APP_DB_PASSWORD',
    'REDIS_PASSWORD',
    'AUTH_JWT_SECRET',
    'API_KEY_PEPPER',
    'METRICS_TOKEN',
  ]) {
    if (!/^[a-fA-F0-9]{64,}$/.test(env[key] ?? '')) errors.add(key);
  }
  for (const [key, protocols] of [
    ['SMTP_URL', ['smtp:', 'smtps:']],
    ['VAULT_ADDR', ['https:']],
  ]) {
    try {
      if (!protocols.includes(new URL(env[key]).protocol)) errors.add(key);
    } catch {
      errors.add(key);
    }
  }
  for (const [key, expected] of [
    ['KMS_PROVIDER', 'vault'],
    ['ADMIN_MFA_REQUIRED', 'true'],
    ['MAIL_TRANSPORT', 'smtp'],
    ['ALLOW_SIGNUP', 'false'],
  ]) {
    if (env[key] !== expected) errors.add(key);
  }
  if (!/^[1-9]\d*$/.test(env.MFA_THROTTLE_MAX ?? '')) errors.add('MFA_THROTTLE_MAX');
  return [...errors];
}

function main(command) {
  const target = new URL('./.env.staging', import.meta.url);
  if (command === 'init') {
    const template = readFileSync(new URL('./.env.staging.example', import.meta.url), 'utf8');
    const generated = template.replace(
      /^([A-Z0-9_]+)=GENERATE$/gm,
      (_, key) => `${key}=${randomBytes(32).toString('hex')}`,
    );
    writeFileSync(target, generated, { mode: 0o600, flag: 'wx' });
    console.log(
      'Created deploy/.env.staging (0600). Complete host, domain, operators, SMTP and Vault.',
    );
  } else if (command === 'check') {
    const errors = validateStaging(parseEnv(readFileSync(target, 'utf8')));
    if (errors.length) {
      console.error(`Staging configuration needs fields: ${errors.join(', ')}`);
      process.exitCode = 1;
    } else
      console.log(
        'Staging configuration is complete. Connectivity and operator acceptance remain to be verified.',
      );
  } else if (command === 'bootstrap') {
    bootstrapOperators(parseEnv(readFileSync(target, 'utf8')));
    console.log(
      'Two operator accounts bootstrapped. Each operator must enroll MFA and store recovery codes.',
    );
  } else throw new Error('Usage: node deploy/staging.mjs init|check|bootstrap');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv[2]);
  } catch {
    console.error(
      'Staging command failed. Check command, file existence and permissions; existing ENV is never overwritten.',
    );
    process.exitCode = 1;
  }
}
