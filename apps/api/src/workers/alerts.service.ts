import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from 'pino';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { LOGGER } from '../infra/tokens.js';

/**
 * Operational alerts (reconciliation, expired reservations, low balance). MVP channels: structured log +
 * optional webhook (Slack/Teams compatible `{text}`); e-mail delivery is a later task (OMCP-507 note).
 */
@Injectable()
export class AlertsService {
  readonly sent: { kind: string; text: string }[] = [];

  constructor(
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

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
    } catch (e) {
      this.log.error({ err: (e as Error).message }, 'alert webhook failed');
    }
  }
}
