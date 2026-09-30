/**
 * OMCP-809: invitations by e-mail replace the temporary password the API used to return. A real SMTP server
 * runs in the test process, so the link is read from the message that was actually sent.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import { SMTPServer } from 'smtp-server';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LOGGER } from '../src/infra/tokens.js';
import { http, startStack, type AnyJson, type Stack } from './helpers.js';
import { freePort } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;
let smtp: SMTPServer;
let smtpPort: number;
const inbox: { to: string[]; raw: string }[] = [];

const letters = () =>
  Array.from(randomBytes(6), (b) => String.fromCharCode(97 + (b % 26))).join('');
const uniq = letters();

/** Decodes the text part of a raw message (quoted-printable or base64) back to plain text. */
function bodyOf(raw: string): string {
  const [head, ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join('\n\n');
  if (/content-transfer-encoding:\s*base64/i.test(head ?? ''))
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (/content-transfer-encoding:\s*quoted-printable/i.test(head ?? ''))
    return Buffer.from(
      body
        .replace(/=\r?\n/g, '')
        .replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
      'latin1',
    ).toString('utf8');
  return body;
}

const mailTo = (email: string) => inbox.filter((m) => m.to.includes(email));
function tokenFor(email: string, nth = -1): string {
  const msgs = mailTo(email);
  const m = msgs.at(nth);
  if (!m) throw new Error(`no mail for ${email}`);
  const t = /accept-invite\?token=(omcp_inv_[A-Za-z0-9_%-]+)/.exec(bodyOf(m.raw));
  if (!t) throw new Error('no link in mail');
  return decodeURIComponent(t[1]!);
}

const admin = { token: '', orgId: '' };
const other = { token: '', orgId: '' };
let memberToken = '';
const invite = (email: string, role = 'member', token = admin.token) =>
  http(stack.apiUrl, 'POST', '/v1/org/members', { email, role }, token);
const preview = (t: string) =>
  http(stack.apiUrl, 'GET', `/v1/invitations/preview?token=${encodeURIComponent(t)}`);
const accept = (t: string, body: object = {}) =>
  http(stack.apiUrl, 'POST', '/v1/invitations/accept', { token: t, ...body });
const login = (email: string, password: string) =>
  http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password });
const email = (n: string) => `${n}-${uniq}@invite.test`;

beforeAll(async () => {
  smtpPort = await freePort();
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    logger: false,
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        inbox.push({
          to: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(smtpPort, '127.0.0.1', r));
  stack = await startStack({
    MAIL_TRANSPORT: 'smtp',
    SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
    MAIL_FROM: 'onemcp <no-reply@invite.test>',
    INVITE_MAX_PER_HOUR: '40',
    INVITE_ACCEPT_MAX_PER_5MIN: '100000',
  });
  const a = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: email('owner'),
    password: 'password123',
    orgName: `Invite Co ${uniq}`,
  });
  admin.token = a.body.token;
  admin.orgId = a.body.org.id;
  const o = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: email('rival'),
    password: 'password123',
    orgName: `Rival Co ${uniq}`,
  });
  other.token = o.body.token;
  other.orgId = o.body.org.id;
  // A plain member of the first org.
  const mEmail = email('plainmember');
  await invite(mEmail, 'member');
  await accept(tokenFor(mEmail), { password: 'password123' });
  memberToken = (await login(mEmail, 'password123')).body.token;
});
afterAll(async () => {
  await stack?.close();
  await new Promise<void>((r) => smtp.close(() => r()));
  await db.$disconnect();
});

describe('inviting', () => {
  it('sends an e-mail with a one-time link and returns neither a password nor the token', async () => {
    const to = email('new1');
    const r = await invite(to, 'admin');
    expect(r.status).toBeLessThan(300);
    expect(r.body).toMatchObject({ email: to, role: 'admin', status: 'invited', emailSent: true });
    const flat = JSON.stringify(r.body);
    expect(flat).not.toMatch(/omcp_inv_|tempPassword|password|token|link/i);

    const token = tokenFor(to);
    expect(token).toMatch(/^omcp_inv_[A-Za-z0-9_-]{43}$/); // 256 bits
    const text = bodyOf(mailTo(to).at(-1)!.raw);
    expect(text).toContain(`Invite Co ${uniq}`);
    expect(text).toContain('/accept-invite?token=');
  });

  it('stores only an HMAC of the token', async () => {
    const to = email('hash1');
    await invite(to);
    const token = tokenFor(to);
    const row = await withSystem(db, 't', (tx) =>
      tx.invitation.findFirstOrThrow({ where: { orgId: admin.orgId, email: to } }),
    );
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.tokenHash).toBe(
      createHmac('sha256', process.env.API_KEY_PEPPER!).update(token).digest('hex'),
    );
    expect(row.role).toBe('member');
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
  });

  it('only owners and admins can invite, ownership cannot be granted, members are not re-invited', async () => {
    expect((await invite(email('x1'), 'member', memberToken)).status).toBe(403);
    expect((await invite(email('x2'), 'owner')).status).toBe(400);
    const dup = email('plainmember');
    expect((await invite(dup)).status).toBe(409);
  });

  it('re-inviting replaces the link: only the newest works, and only one is pending', async () => {
    const to = email('resend');
    await invite(to);
    const first = tokenFor(to);
    await invite(to);
    const second = tokenFor(to);
    expect(second).not.toBe(first);
    expect((await preview(first)).status).toBe(400);
    expect((await preview(second)).status).toBe(200);
    const pending = (await http(stack.apiUrl, 'GET', '/v1/org/invitations', undefined, admin.token))
      .body as AnyJson[];
    expect(pending.filter((p) => p.email === to)).toHaveLength(1);
  });
});

describe('accepting', () => {
  it('a new person previews, sets a password, joins with the invited role and can log in', async () => {
    const to = email('joiner');
    await invite(to, 'billing');
    const t = tokenFor(to);
    const p = await preview(t);
    expect(p.body).toMatchObject({
      orgName: `Invite Co ${uniq}`,
      email: to,
      role: 'billing',
      needsPassword: true,
    });

    // No password for a new account: refused, and the token is NOT consumed.
    expect((await accept(t)).status).toBe(400);
    expect((await preview(t)).status).toBe(200);

    const r = await accept(t, { password: 'a-strong-pass-1', name: 'Joiner' });
    expect(r.status).toBeLessThan(300);
    expect(r.body).toEqual({ status: 'created', email: to });

    const session = await login(to, 'a-strong-pass-1');
    expect(session.status).toBeLessThan(300);
    expect(session.body.org.id).toBe(admin.orgId);
    expect(session.body.org.role).toBe('billing');
    const audit = await withSystem(db, 't', (tx) =>
      tx.auditEvent.findFirst({
        where: { orgId: admin.orgId, action: 'org.member_joined' },
        orderBy: { seq: 'desc' },
      }),
    );
    expect(audit?.payload).toMatchObject({ role: 'billing', accountCreated: true });
  });

  it('is single use', async () => {
    const to = email('once');
    await invite(to);
    const t = tokenFor(to);
    expect((await accept(t, { password: 'password123' })).status).toBeLessThan(300);
    const again = await accept(t, { password: 'password123' });
    expect(again.status).toBe(400);
    expect((await preview(t)).status).toBe(400);
  });

  it('many parallel accepts: exactly one wins and exactly one membership exists', async () => {
    // An existing account: no password hashing, so the requests really overlap inside the database.
    const to = email('race');
    const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: to,
      password: 'password123',
      orgName: `Race ${uniq}`,
    });
    expect(s.status).toBeLessThan(300);
    await invite(to);
    const t = tokenFor(to);
    const results = await Promise.all(Array.from({ length: 10 }, () => accept(t)));
    expect(results.filter((r) => r.status < 300)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(9);
    const audits = await withSystem(db, 't', (tx) =>
      tx.auditEvent.count({
        where: {
          orgId: admin.orgId,
          action: 'org.member_joined',
          target: { not: null },
          payload: { path: ['invitation'], not: '' },
        },
      }),
    );
    expect(audits).toBeGreaterThan(0);
    const members = await withSystem(db, 't', (tx) =>
      tx.membership.count({ where: { orgId: admin.orgId, user: { email: to } } }),
    );
    expect(members).toBe(1);
  });

  it('gives one uniform answer for a wrong, expired, revoked or used link', async () => {
    const expired = email('expired');
    await invite(expired);
    const tExpired = tokenFor(expired);
    await withSystem(db, 't', (tx) =>
      tx.invitation.updateMany({
        where: { orgId: admin.orgId, email: expired },
        data: { expiresAt: new Date(Date.now() - 1000) },
      }),
    );

    const revoked = email('revoked');
    await invite(revoked);
    const tRevoked = tokenFor(revoked);
    const inv = await withSystem(db, 't', (tx) =>
      tx.invitation.findFirstOrThrow({ where: { orgId: admin.orgId, email: revoked } }),
    );
    expect(
      (await http(stack.apiUrl, 'DELETE', `/v1/org/invitations/${inv.id}`, undefined, admin.token))
        .status,
    ).toBe(200);

    const used = email('used');
    await invite(used);
    const tUsed = tokenFor(used);
    await accept(tUsed, { password: 'password123' });

    const bodies = [];
    for (const t of [tExpired, tRevoked, tUsed, 'omcp_inv_' + 'A'.repeat(43), 'garbage', '']) {
      const r = await accept(t, { password: 'password123' });
      expect(r.status, t.slice(0, 12)).toBe(400);
      bodies.push(`${r.body.error.code}:${r.body.error.message}`);
      expect((await preview(t)).status).toBe(400);
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('an existing account joins with the token alone and its password is not touched', async () => {
    const to = email('existing');
    const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: to,
      password: 'original-pass-1',
      orgName: `Own ${uniq}`,
    });
    expect(s.status).toBeLessThan(300);
    await invite(to);
    const t = tokenFor(to);
    expect((await preview(t)).body.needsPassword).toBe(false);
    const r = await accept(t, { password: 'attacker-chosen-pass' });
    expect(r.body).toEqual({ status: 'joined', email: to });
    expect((await login(to, 'original-pass-1')).status).toBeLessThan(300);
    expect((await login(to, 'attacker-chosen-pass')).status).toBe(401);
    const roles = await withSystem(db, 't', (tx) =>
      tx.membership.findMany({ where: { user: { email: to } } }),
    );
    expect(roles.map((m) => m.orgId)).toContain(admin.orgId);
  });
});

describe('isolation and abuse limits', () => {
  it('another org cannot list or revoke invitations of this org', async () => {
    const to = email('iso');
    await invite(to);
    const inv = await withSystem(db, 't', (tx) =>
      tx.invitation.findFirstOrThrow({ where: { orgId: admin.orgId, email: to } }),
    );
    const list = (await http(stack.apiUrl, 'GET', '/v1/org/invitations', undefined, other.token))
      .body as AnyJson[];
    expect(list.find((i) => i.id === inv.id)).toBeUndefined();
    const del = await http(
      stack.apiUrl,
      'DELETE',
      `/v1/org/invitations/${inv.id}`,
      undefined,
      other.token,
    );
    expect(del.status).toBe(404);
    expect((await preview(tokenFor(to))).status).toBe(200); // still valid
  });

  it('rate-limits invitations per org', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 44; i++)
      statuses.push((await invite(email(`rl${i}`), 'member', other.token)).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(statuses.slice(0, 5).every((s) => s < 300)).toBe(true);
  });

  it('rate-limits token guessing per IP on preview and accept', async () => {
    const redis = (stack.api as unknown as { get: (t: symbol) => import('ioredis').Redis }).get(
      (await import('../src/infra/tokens.js')).REDIS,
    );
    const keys = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(
      (ip) => `omcp:api:throttle:invite-accept:${ip}`,
    );
    for (const k of keys) await redis.set(k, '100000', 'EX', 30);
    try {
      expect((await preview('omcp_inv_' + 'B'.repeat(43))).status).toBe(429);
      expect((await accept('omcp_inv_' + 'B'.repeat(43), { password: 'password123' })).status).toBe(
        429,
      );
    } finally {
      await redis.del(...keys);
    }
    expect((await preview('omcp_inv_' + 'B'.repeat(43))).status).toBe(400);
  });

  it('when e-mail cannot be sent it says so, and neither the body nor the link reaches the logs', async () => {
    const log = stack.api.get<Logger>(LOGGER);
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => vi.spyOn(log, l));
    await new Promise<void>((r) => smtp.close(() => r()));
    const to = email('down');
    const r = await invite(to);
    expect(r.body.emailSent).toBe(false);
    for (const s of spies) {
      const seen = JSON.stringify(s.mock.calls);
      expect(seen).not.toContain('omcp_inv_');
      expect(seen).not.toContain('accept-invite');
      s.mockRestore();
    }
    // The invitation exists; the admin can see it and resend.
    const pending = (await http(stack.apiUrl, 'GET', '/v1/org/invitations', undefined, admin.token))
      .body as AnyJson[];
    expect(pending.some((p) => p.email === to)).toBe(true);
    smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS', 'AUTH'],
      logger: false,
      onData: (s, _sess, cb) => {
        s.resume();
        s.on('end', () => cb());
      },
    });
    await new Promise<void>((res) => smtp.listen(smtpPort, '127.0.0.1', res));
  });
});
