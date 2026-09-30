import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { readFileSync } from 'node:fs';
import { validateStaging, bootstrapOperators } from './staging.mjs';

function configured() {
  const env = parseEnv(readFileSync(new URL('./.env.staging.example', import.meta.url), 'utf8'));
  for (const key of Object.keys(env)) if (env[key] === 'GENERATE') env[key] = 'a'.repeat(64);
  return {
    ...env,
    ONEMCP_DOMAIN: 'staging.internal.company.pl',
    ACME_EMAIL: 'ops@company.pl',
    STAGING_SSH_HOST: 'ops@staging-host',
    STAGING_ADMIN_1_EMAIL: 'one@company.pl',
    STAGING_ADMIN_2_EMAIL: 'two@company.pl',
    SMTP_URL: 'smtps://user:secret@smtp.company.pl:465',
    VAULT_ADDR: 'https://vault.company.pl',
    VAULT_TOKEN: 'sensitive-token',
  };
}
test('accepts complete staging configuration', () =>
  assert.deepEqual(validateStaging(configured()), []));
test('rejects incomplete template', () => {
  const errors = validateStaging(
    parseEnv(readFileSync(new URL('./.env.staging.example', import.meta.url), 'utf8')),
  );
  assert.ok(errors.includes('STAGING_SSH_HOST'));
  assert.ok(errors.includes('SMTP_URL'));
  assert.ok(errors.includes('ONEMCP_DOMAIN'));
});
test('rejects disabled MFA, local KMS, duplicate operators and weak passwords', () => {
  const env = configured();
  Object.assign(env, {
    ADMIN_MFA_REQUIRED: 'false',
    KMS_PROVIDER: 'local',
    STAGING_ADMIN_2_EMAIL: env.STAGING_ADMIN_1_EMAIL.toUpperCase(),
    STAGING_ADMIN_1_PASSWORD: 'short',
  });
  for (const key of [
    'ADMIN_MFA_REQUIRED',
    'KMS_PROVIDER',
    'STAGING_ADMIN_2_EMAIL',
    'STAGING_ADMIN_1_PASSWORD',
  ]) {
    assert.ok(validateStaging(env).includes(key));
  }
});
test('invalid credential URLs return only field names and ENV does not execute shell', () => {
  const env = {
    ...configured(),
    SMTP_URL: 'secret-bad-url',
    VAULT_ADDR: 'http://secret-token@vault',
  };
  assert.deepEqual(validateStaging(env), ['SMTP_URL', 'VAULT_ADDR']);
  assert.equal(parseEnv('VALUE="$(touch /tmp/not-executed)"').VALUE, '$(touch /tmp/not-executed)');
});
test('bootstrap passes passwords only through environment and stops on failure', () => {
  const env = configured();
  let calls = 0;
  bootstrapOperators(env, (command, args, options) => {
    calls++;
    assert.equal(command, 'docker');
    assert.ok(args.includes('--no-deps'));
    assert.ok(!args.join(' ').includes(env.STAGING_ADMIN_1_PASSWORD));
    assert.equal(options.env.ONEMCP_ADMIN_PASSWORD, env[`STAGING_ADMIN_${calls}_PASSWORD`]);
    return { status: 0 };
  });
  assert.equal(calls, 2);
  calls = 0;
  assert.throws(
    () =>
      bootstrapOperators(env, () => {
        calls++;
        return { status: 1 };
      }),
    /bootstrap failed/,
  );
  assert.equal(calls, 1);
});
