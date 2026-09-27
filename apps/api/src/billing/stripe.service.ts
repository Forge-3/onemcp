import { Inject, Injectable } from '@nestjs/common';
import Stripe from 'stripe';
import { CONFIG, type ApiConfig } from '../config/config.js';

/** Thin Stripe wrapper; `null` client means Stripe is not configured (demo mode). */
@Injectable()
export class StripeService {
  readonly client: Stripe | null;

  constructor(@Inject(CONFIG) private readonly cfg: ApiConfig) {
    const key = cfg.STRIPE_SECRET_KEY;
    this.client =
      key && !key.endsWith('_xxx')
        ? new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: 'onemcp' } })
        : null;
  }

  get webhookSecret(): string | null {
    const s = this.cfg.STRIPE_WEBHOOK_SECRET;
    return s && !s.endsWith('_xxx') ? s : null;
  }

  /** Verify signature and parse; throws on mismatch. Works without a Stripe client (signature only). */
  constructEvent(raw: Buffer, signature: string): Stripe.Event {
    if (!this.webhookSecret) throw new Error('webhook secret not configured');
    return Stripe.webhooks.constructEvent(raw, signature, this.webhookSecret);
  }
}

/** Stripe amounts are in cents (USD); micros = cents × 10 000. */
export const centsToMicros = (cents: number): bigint => BigInt(Math.round(cents)) * 10_000n;
export const microsToCents = (micros: bigint): number => Number((micros + 9_999n) / 10_000n);
