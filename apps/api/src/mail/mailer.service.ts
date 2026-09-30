import { Inject, Injectable } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import type { Logger } from 'pino';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { LOGGER } from '../infra/tokens.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Outgoing e-mail (OMCP-809). `MAIL_TRANSPORT=smtp` sends through SMTP_URL (any provider that speaks SMTP:
 * SES, Postmark, SendGrid, Mailgun, an internal relay). `log` only prints the message and is for local
 * development: the production config refuses it, because the message carries a one-time link.
 */
@Injectable()
export class MailerService {
  private readonly transporter: Transporter | null;

  constructor(
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {
    this.transporter =
      cfg.MAIL_TRANSPORT === 'smtp' && cfg.SMTP_URL
        ? createTransport({
            url: cfg.SMTP_URL,
            connectionTimeout: 10_000,
            greetingTimeout: 10_000,
            socketTimeout: 20_000,
          })
        : null;
  }

  async send(mail: Mail): Promise<void> {
    if (!this.transporter) {
      this.log.info(
        { to: mail.to, subject: mail.subject, text: mail.text },
        'mail (log transport)',
      );
      return;
    }
    await this.transporter.sendMail({
      from: this.cfg.MAIL_FROM,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
    });
  }
}
