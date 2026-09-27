import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { LOGGER, REDIS_SUB } from './tokens.js';

type Handler = (message: string) => void | Promise<void>;

/** Redis pub/sub fan-out (catalog:changed, apikeys:changed, …) on a single subscriber connection. */
@Injectable()
export class BusService implements OnModuleDestroy {
  private readonly handlers = new Map<string, Handler[]>();
  private attached = false;

  constructor(
    @Inject(REDIS_SUB) private readonly sub: Redis,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async subscribe(channel: string, handler: Handler): Promise<void> {
    if (!this.attached) {
      this.attached = true;
      this.sub.on('message', (ch: string, msg: string) => {
        for (const h of this.handlers.get(ch) ?? []) {
          Promise.resolve(h(msg)).catch((e: unknown) =>
            this.log.error({ err: e, channel: ch }, 'bus handler failed'),
          );
        }
      });
    }
    const list = this.handlers.get(channel) ?? [];
    list.push(handler);
    this.handlers.set(channel, list);
    if (list.length === 1) await this.sub.subscribe(channel);
  }

  onModuleDestroy(): void {
    this.handlers.clear();
  }
}
