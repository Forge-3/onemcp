import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from './tokens.js';

/** Publishes invalidation messages consumed by gateways (api keys, policies, credentials, catalog). */
@Injectable()
export class BusService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async publish(channel: string, payload: Record<string, unknown>): Promise<void> {
    await this.redis.publish(channel, JSON.stringify(payload));
  }
}
