import { Inject, Injectable } from '@nestjs/common';
import { STREAMS, type AuditEventMessage, type UsageEventMessage } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { LOGGER, REDIS } from '../infra/tokens.js';

/** Usage and audit events → Redis stream (durable), persisted by the api worker. Off the critical path. */
@Injectable()
export class EventsService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  emit(event: UsageEventMessage | AuditEventMessage): void {
    this.redis
      .xadd(STREAMS.events, 'MAXLEN', '~', '1000000', '*', 'event', JSON.stringify(event))
      .catch((e: unknown) => this.log.error({ err: e, type: event.type }, 'event publish failed'));
  }
}
