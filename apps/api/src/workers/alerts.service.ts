import { randomUUID } from 'node:crypto';
import { Money } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from 'pino';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { MailerService } from '../mail/mailer.service.js';
import { LOGGER, REDIS } from '../infra/tokens.js';

/**
 * Operational alerts (reconciliation, expired reservations, low balance). MVP channels: structured log +
 * optional webhook (Slack/Teams compatible `{text}`); low-balance e-mail via MailerService (OMCP-507).
 */
@Injectable()
export class AlertsService {
  readonly sent: { kind: string; text: string }[] = [];

  constructor(
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  /** A short lease excludes concurrent workers; successful delivery suppresses further alerts that day. */
  async lowBalance(
    orgId: string,
    balance: bigint,
    threshold: bigint,
    email: string | null,
  ): Promise<boolean> {
    const key = `omcp:alert:lowbal:${orgId}:${new Date().toISOString().slice(0, 10)}`;
    const lease = randomUUID();
    if (!(await this.redis.set(key, lease, 'EX', 120, 'NX'))) return false;
    const text = `Org ${orgId} balance ${Money.toUsdString(balance)} below ${Money.toUsdString(threshold)}`;
    try {
      await this.send('low_balance', text, { orgId });
      if (email) await this.mailer.send({ to: email, subject: 'onemcp: low balance alert', text });
      await this.redis.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("SET", KEYS[1], "sent", "EX", 86400) end; return 0',
        1,
        key,
        lease,
      );
      return true;
    } catch {
      // Transport errors may contain credentials or recipients: log metadata only.
      this.log.error({ alert: 'low_balance', orgId }, 'low balance delivery failed; will retry');
      await this.redis.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end; return 0',
        1,
        key,
        lease,
      );
      return false;
    }
  }

  async send(kind: string, text: string, meta: Record<string, unknown> = {}): Promise<void> {
    this.sent.push({ kind, text });
    if (this.sent.length > 100) this.sent.shift();
    this.log.warn({ alert: kind, ...meta }, text);
    if (!this.cfg.ALERT_WEBHOOK_URL) return;
    try {
      await fetch(this.cfg.ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[onemcp:${kind}] ${text}` }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // A transport error may include the webhook URL or credentials.
      this.log.error({ alert: kind }, 'alert webhook failed');
    }
  }
}
