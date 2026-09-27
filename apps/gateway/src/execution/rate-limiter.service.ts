import { Inject, Injectable } from '@nestjs/common';
import { LUA_RATE_LIMIT, OnemcpError } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { REDIS } from '../infra/tokens.js';

export interface Bucket {
  key: string;
  /** Sustained rate (requests per second). */
  rps: number;
  /** Burst size; default max(1, 2 × rps). */
  burst?: number;
}

/** Redis token buckets (Lua, all-or-nothing across org, key and provider buckets). */
@Injectable()
export class RateLimiterService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async check(buckets: Bucket[]): Promise<void> {
    if (buckets.length === 0) return;
    const args: string[] = [String(Date.now())];
    for (const b of buckets) {
      const burst = b.burst ?? Math.max(1, Math.ceil(b.rps * 2));
      args.push(String(burst), String(b.rps / 1000));
    }
    const [allowed, retryMs] = (await this.redis.eval(
      LUA_RATE_LIMIT,
      buckets.length,
      ...buckets.map((b) => `omcp:rl:${b.key}`),
      ...args,
    )) as [number, number];
    if (allowed !== 1) {
      throw new OnemcpError('RATE_LIMITED', 'Rate limit exceeded.', {
        retryAfterS: Math.max(1, Math.ceil(retryMs / 1000)),
      });
    }
  }
}
