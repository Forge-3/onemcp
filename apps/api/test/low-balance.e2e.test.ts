/** OMCP-507: real SMTP delivery plus Redis deduplication under parallel reconciliation. */
import { randomUUID } from 'node:crypto';
import { createDb, withOrg, withSystem } from '@onemcp/db';
import { billingKeys, Money } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { CONFIG, type ApiConfig } from '../src/config/config.js';
import { AlertsService } from '../src/workers/alerts.service.js';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MailerService } from '../src/mail/mailer.service.js';
import { LOGGER, REDIS } from '../src/infra/tokens.js';
import { WorkersService } from '../src/workers/workers.service.js';
import { freePort, http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 4 });
let stack: Stack;
let smtp: SMTPServer;
let workers: WorkersService;
let redis: Redis;
let rejectedRecipient: string | null = null;
const inbox: { to: string[]; raw: string }[] = [];
const created: string[] = [];
const key = (orgId: string) =>
  `omcp:alert:lowbal:${orgId}:${new Date().toISOString().slice(0, 10)}`;

async function org(threshold: string | null, email: string | null, postpaid = false) {
  const signup = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email: `lb-${randomUUID()}@test.dev`,
    password: 'password123',
    orgName: 'Low balance test',
  });
  expect(signup.status).toBe(201);
  const orgId = signup.body.org.id as string;
  created.push(orgId);
  const policy = await http(
    stack.apiUrl,
    'PUT',
    '/v1/policies',
    { lowBalanceAlertUsd: threshold, alertEmail: email },
    signup.body.token,
  );
  expect(policy.status).toBe(200);
  if (postpaid)
    await withSystem(db, 'low balance test', (tx) =>
      tx.org.update({ where: { id: orgId }, data: { billingMode: 'postpaid' } }),
    );
  await redis.hset(billingKeys.balance(orgId), 'wallet', '0', 'held', '0');
  return orgId;
}
beforeAll(async () => {
  const port = await freePort();
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['AUTH', 'STARTTLS'],
    logger: false,
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        if (session.envelope.rcptTo.some((r) => r.address === rejectedRecipient))
          return cb(new Error('smtp-secret-sentinel'));
        inbox.push({
          to: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(port, '127.0.0.1', r));
  stack = await startStack({
    MAIL_TRANSPORT: 'smtp',
    SMTP_URL: `smtp://127.0.0.1:${port}`,
    MAIL_FROM: 'onemcp <noreply@test.dev>',
    ALERT_WEBHOOK_URL: '',
  });
  workers = stack.api.get(WorkersService);
  redis = stack.api.get<Redis>(REDIS);
  // Outbox lag defers reconciliation; drain existing test events before asserting delivery.
  for (let n = 0; n < 100; n++)
    if ((await workers.billing.tick()) + (await workers.events.tick()) === 0) break;
});
afterAll(async () => {
  vi.restoreAllMocks();
  for (const orgId of created) {
    await withOrg(db, orgId, (tx) =>
      tx.policy.update({
        where: { orgId },
        data: { lowBalanceAlertMicros: null, alertEmail: null },
      }),
    );
    await redis.del(key(orgId), billingKeys.balance(orgId));
  }
  await stack?.close();
  await new Promise<void>((r) => smtp?.close(() => r()));
  await db.$disconnect();
});

describe('low balance e-mail', () => {
  it('never logs webhook transport errors containing secrets', async () => {
    const cfg = stack.api.get<ApiConfig>(CONFIG);
    const previous = cfg.ALERT_WEBHOOK_URL;
    cfg.ALERT_WEBHOOK_URL = 'https://alerts.test.dev/private-token';
    const log = vi.spyOn(stack.api.get<Logger>(LOGGER), 'error');
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('private-token smtp-password'));
    try {
      await stack.api.get(AlertsService).send('low_balance', 'metadata-only test');
      expect(log).toHaveBeenCalledWith({ alert: 'low_balance' }, 'alert webhook failed');
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-token');
      expect(JSON.stringify(log.mock.calls)).not.toContain('smtp-password');
    } finally {
      cfg.ALERT_WEBHOOK_URL = previous;
      transport.mockRestore();
      log.mockRestore();
    }
  });

  it('uses the configured recipient and ledger amount, sends once for parallel runs and repeats next day', async () => {
    const email = `finance-${randomUUID()}@test.dev`;
    const id = await org('10', email);
    // A corrupted high mirror cannot hide a low ledger balance.
    await redis.hset(billingKeys.balance(id), 'wallet', Money.fromUsd('100').toString());
    await Promise.all([workers.reconcile(), workers.reconcile()]);
    expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(1);
    const mail = inbox.find((m) => m.to.includes(email))!;
    expect(mail.raw).toContain('Subject: onemcp: low balance alert');
    expect(mail.raw).toContain('balance $0.00 below $10.00');
    expect(await redis.get(key(id))).toBe('sent');
    await workers.reconcile();
    expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(1);
    // A different UTC date uses an independent key.
    const future = Date.now() + 86_400_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(future);
    try {
      await workers.reconcile();
      expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(2);
      await redis.del(key(id));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send at the threshold, without a threshold, without a recipient, or for postpaid', async () => {
    const email = `skip-${randomUUID()}@test.dev`;
    const ids = [
      await org('0', email),
      await org(null, email),
      await org('10', null),
      await org('10', email, true),
    ];
    const mailer = vi.spyOn(stack.api.get(MailerService), 'send');
    await workers.reconcile();
    expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(0);
    expect(mailer.mock.calls.some(([mail]) => ids.some((id) => mail.text.includes(id)))).toBe(
      false,
    );
    expect(await redis.get(key(ids[2]!))).toBe('sent'); // log/webhook still deduplicated without e-mail.
    mailer.mockRestore();
  });

  it('releases the delivery lease on SMTP failure and retries successfully', async () => {
    const email = `retry-${randomUUID()}@test.dev`;
    const id = await org('10', email);
    const healthyEmail = `healthy-${randomUUID()}@test.dev`;
    await org('10', healthyEmail);
    rejectedRecipient = email;
    try {
      await workers.reconcile();
      expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(0);
      expect(await redis.get(key(id))).toBeNull();
      expect(inbox.filter((m) => m.to.includes(healthyEmail))).toHaveLength(1);
    } finally {
      rejectedRecipient = null;
    }
    await workers.reconcile();
    expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(1);
    await workers.reconcile();
    expect(inbox.filter((m) => m.to.includes(email))).toHaveLength(1);
  });
});
