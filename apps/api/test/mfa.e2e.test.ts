/** OMCP-904: second factor on the real API, Postgres and Redis. */
import { randomUUID } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import { stepOf, totpAt, type KmsProvider } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MfaService } from '../src/identity/mfa.service.js';
import { JwtService } from '../src/identity/jwt.service.js';
import { KMS, REDIS } from '../src/infra/tokens.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;
let redis: Redis;
const call = (path: string, body: unknown, token?: string) =>
  http(stack.apiUrl, 'POST', `/v1/auth/${path}`, body, token);
const password = 'password123';

async function account(admin = false, role: 'owner' | 'member' = 'owner') {
  const email = `mfa-${randomUUID()}@test.dev`;
  const signup = await call('signup', { email, password, orgName: 'MFA test' });
  expect(signup.status).toBe(201);
  const { user, org } = signup.body;
  if (admin || role !== 'owner')
    await withSystem(db, 'mfa test account', async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { isPlatformAdmin: admin } });
      await tx.membership.update({
        where: { orgId_userId: { orgId: org.id, userId: user.id } },
        data: { role },
      });
    });
  const login = await call('login', { email, password });
  return {
    id: user.id as string,
    email,
    orgId: org.id as string,
    token: login.body.token as string,
  };
}
async function enrolled(admin = false, role: 'owner' | 'member' = 'owner') {
  const a = await account(admin, role);
  const setup = await call('mfa/setup', {}, a.token);
  expect(setup.status).toBe(201);
  const secret = setup.body.secret as string;
  const step = stepOf(Date.now());
  // Leave the current step free for the sign-in test, without waiting 30 seconds.
  const enabled = await call('mfa/enable', { code: totpAt(secret, step - 1) }, a.token);
  expect(enabled.status).toBe(201);
  return {
    ...a,
    secret,
    step,
    token: enabled.body.token as string,
    oldToken: a.token,
    codes: enabled.body.recoveryCodes as string[],
  };
}
const pending = async (a: { email: string }) => {
  const r = await call('login', { email: a.email, password });
  expect(r.status).toBe(200);
  expect(r.body.mfaRequired).toBe(true);
  expect(r.body.token).toBeUndefined();
  return r.body.mfaToken as string;
};
const verify = (mfaToken: string, challenge: { code?: string; recoveryCode?: string }) =>
  call('mfa/verify', { mfaToken, ...challenge });

beforeAll(async () => {
  stack = await startStack({ ADMIN_MFA_REQUIRED: 'true', MFA_THROTTLE_MAX: '5' });
  redis = stack.api.get<Redis>(REDIS);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await stack?.close();
  await db.$disconnect();
});

describe('MFA (OMCP-904)', () => {
  it('rolls back enable, disable and reset when their audit fails', async () => {
    const user = await account();
    const setup = await call('mfa/setup', {}, user.token);
    expect(setup.status).toBe(201);
    const service = stack.api.get(MfaService);
    const failAudit = async () => {
      throw new Error('injected audit failure');
    };
    const code = totpAt(setup.body.secret as string, stepOf(Date.now()));
    await expect(service.enable(user.id, code, failAudit)).rejects.toThrow(
      'injected audit failure',
    );
    const row = () =>
      withSystem(db, 'test MFA audit rollback', (tx) =>
        tx.userMfa.findUniqueOrThrow({ where: { userId: user.id } }),
      );
    expect((await row()).enabledAt).toBeNull();
    expect((await row()).lastStep).toBeNull();
    const enabled = await call('mfa/enable', { code }, user.token);
    expect(enabled.status).toBe(201);
    await expect(
      service.disable(
        user.id,
        { recoveryCode: enabled.body.recoveryCodes[0] as string },
        failAudit,
      ),
    ).rejects.toThrow('injected audit failure');
    expect((await row()).enabledAt).not.toBeNull();
    await expect(service.reset(user.id, failAudit)).rejects.toThrow('injected audit failure');
    expect((await row()).enabledAt).not.toBeNull();
  });

  it('enrols, encrypts the secret, shows hashed recovery codes once and upgrades the session', async () => {
    const a = await enrolled(true);
    expect(a.codes).toHaveLength(10);
    const row = await withSystem(db, 'mfa test', (tx) =>
      tx.userMfa.findUniqueOrThrow({ where: { userId: a.id } }),
    );
    expect(Buffer.from(row.ciphertext).toString()).not.toContain(a.secret);
    expect(row.recoveryHashes).toHaveLength(10);
    for (const code of a.codes) expect(row.recoveryHashes).not.toContain(code);
    expect((await http(stack.apiUrl, 'GET', '/v1/me', undefined, a.oldToken)).status).toBe(401);
    const token = await pending(a);
    const r = await verify(token, { code: totpAt(a.secret, stepOf(Date.now())) });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ mfa: true, mfaRequired: true });
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/admin/orgs', undefined, r.body.token)).status,
    ).toBe(200);
    const status = await http(stack.apiUrl, 'GET', '/v1/auth/mfa', undefined, r.body.token);
    expect(status.body).toEqual({ enabled: true, pendingSetup: false, recoveryCodesLeft: 10 });
    const switched = await call('switch-org', { orgId: a.orgId }, r.body.token);
    expect(switched.body.user.mfa).toBe(true);
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/admin/orgs', undefined, switched.body.token)).status,
    ).toBe(200);
  });

  it('rejects replay, including the enrolment code, and codes outside the time window', async () => {
    const a = await enrolled();
    const token = await pending(a);
    expect((await verify(token, { code: totpAt(a.secret, a.step - 1) })).status).toBe(401);
    expect((await verify(token, { code: totpAt(a.secret, stepOf(Date.now()) - 5) })).status).toBe(
      401,
    );
    const code = totpAt(a.secret, stepOf(Date.now()));
    expect((await verify(token, { code })).status).toBe(201);
    expect((await verify(token, { code })).status).toBe(401);
  });

  it('accepts exactly one concurrent TOTP: both requests read the unconsumed step before CAS', async () => {
    const a = await enrolled();
    const token = await pending(a);
    const kms = stack.api.get<KmsProvider>(KMS);
    const unwrap = kms.unwrapKey.bind(kms);
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((r) => {
      release = r;
    });
    const spy = vi.spyOn(kms, 'unwrapKey').mockImplementation(async (...args) => {
      const result = await unwrap(...args);
      if (++arrived === 2) release();
      await barrier;
      return result;
    });
    try {
      const code = totpAt(a.secret, stepOf(Date.now()));
      const results = await Promise.all([verify(token, { code }), verify(token, { code })]);
      expect(arrived).toBe(2);
      expect(results.map((r) => r.status).sort()).toEqual([201, 401]);
    } finally {
      spy.mockRestore();
    }
  });

  it('throttles per user across newly issued pending tokens', async () => {
    const a = await enrolled();
    await redis.del(`omcp:api:throttle:mfa:${a.id}`);
    for (let n = 0; n < 5; n++)
      expect((await verify(await pending(a), { code: 'invalid' })).status).toBe(401);
    expect((await verify(await pending(a), { recoveryCode: a.codes[0]! })).status).toBe(429);
    expect(await redis.ttl(`omcp:api:throttle:mfa:${a.id}`)).toBeGreaterThan(0);
  });

  it('burns a recovery code once, also under parallel use', async () => {
    const a = await enrolled();
    const token = await pending(a);
    expect((await verify(token, { recoveryCode: a.codes[0]! })).status).toBe(201);
    expect((await verify(token, { recoveryCode: a.codes[0]! })).status).toBe(401);
    const results = await Promise.all([
      verify(token, { recoveryCode: a.codes[1]! }),
      verify(token, { recoveryCode: a.codes[1]! }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 401]);
    const row = await withSystem(db, 'mfa test', (tx) =>
      tx.userMfa.findUniqueOrThrow({ where: { userId: a.id } }),
    );
    expect(row.recoveryHashes).toHaveLength(8);
  });

  it('separates pending and session audiences, expires challenges and sets no login cookie before MFA', async () => {
    const a = await enrolled();
    const response = await fetch(`${stack.apiUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: a.email, password }),
    });
    expect(response.headers.get('set-cookie')).toBeNull();
    const token = await pending(a);
    expect((await http(stack.apiUrl, 'GET', '/v1/me', undefined, token)).status).toBe(401);
    expect((await verify(a.token, { recoveryCode: a.codes[0]! })).status).toBe(401);
    const expired = await stack.api.get(JwtService).signMfaPending(a.id, undefined, '-1s');
    expect((await verify(expired, { recoveryCode: a.codes[0]! })).status).toBe(401);
    const web = await fetch(`${stack.apiUrl}/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-onemcp-client': 'web' },
      body: JSON.stringify({ mfaToken: token, recoveryCode: a.codes[0] }),
    });
    expect(web.status).toBe(201);
    expect(web.headers.get('set-cookie')).toContain('HttpOnly');
    expect(((await web.json()) as { token?: string }).token).toBeUndefined();
  });

  it('denies admin routes and role bypass until MFA; ordinary owners retain org access', async () => {
    const a = await account(true, 'member');
    const admin = await http(stack.apiUrl, 'GET', '/v1/admin/orgs', undefined, a.token);
    expect(admin.status).toBe(403);
    expect(admin.body.error.message).toMatch(/^MFA_REQUIRED:/);
    expect((await http(stack.apiUrl, 'GET', '/v1/audit', undefined, a.token)).status).toBe(403);
    const owner = await account();
    expect((await http(stack.apiUrl, 'GET', '/v1/audit', undefined, owner.token)).status).toBe(200);
  });

  it('requires proof to disable, revokes all older MFA sessions and removes operator access', async () => {
    const a = await enrolled(true);
    const other = await verify(await pending(a), { recoveryCode: a.codes[0]! });
    expect((await call('mfa/disable', { code: 'invalid' }, a.token)).status).toBe(401);
    const r = await call('mfa/disable', { recoveryCode: a.codes[1]! }, a.token);
    expect(r.status).toBe(201);
    expect(r.body.user.mfa).toBe(false);
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/admin/orgs', undefined, r.body.token)).status,
    ).toBe(403);
    expect((await http(stack.apiUrl, 'GET', '/v1/me', undefined, other.body.token)).status).toBe(
      401,
    );
    const audit = await withSystem(db, 'mfa test', (tx) =>
      tx.auditEvent.findFirst({ where: { action: 'user.mfa_disabled', target: a.id } }),
    );
    expect(audit).not.toBeNull();
  });

  it('regenerates recovery codes only with proof, invalidates old codes and never reads them back', async () => {
    const a = await enrolled();
    expect((await call('mfa/recovery-codes', { code: 'invalid' }, a.token)).status).toBe(401);
    const r = await call('mfa/recovery-codes', { recoveryCode: a.codes[0]! }, a.token);
    expect(r.status).toBe(201);
    expect(r.body.recoveryCodes).toHaveLength(10);
    const token = await pending(a);
    expect((await verify(token, { recoveryCode: a.codes[1]! })).status).toBe(401);
    expect((await verify(token, { recoveryCode: r.body.recoveryCodes[0] })).status).toBe(201);
  });

  it('allows an enrolled operator to reset another factor, audits it and rejects self-reset', async () => {
    const operator = await enrolled(true);
    const target = await enrolled(true);
    const reset = (id: string, token = operator.token) =>
      http(stack.apiUrl, 'DELETE', `/v1/admin/users/${id}/mfa`, undefined, token);
    expect((await reset(operator.id)).status).toBe(403);
    expect((await reset(target.id, (await account()).token)).status).toBe(403);
    expect((await reset(target.id)).status).toBe(200);
    expect((await reset(target.id)).status).toBe(404);
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/admin/orgs', undefined, target.token)).status,
    ).toBe(401);
    expect((await call('login', { email: target.email, password })).body.user.mfa).toBe(false);
    const audit = await withSystem(db, 'mfa test', (tx) =>
      tx.auditEvent.findFirst({ where: { action: 'user.mfa_reset', target: target.id } }),
    );
    expect(audit?.actor).toBe(`user:${operator.id}`);
  });

  it('prevents enrolment overwrite and activates once under concurrent enable', async () => {
    const a = await account();
    const setup = await call('mfa/setup', {}, a.token);
    const code = totpAt(setup.body.secret, stepOf(Date.now()));
    const results = await Promise.all([
      call('mfa/enable', { code }, a.token),
      call('mfa/enable', { code }, a.token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const token = results.find((r) => r.status === 201)!.body.token;
    expect((await call('mfa/setup', {}, token)).status).toBe(409);
  });
});
