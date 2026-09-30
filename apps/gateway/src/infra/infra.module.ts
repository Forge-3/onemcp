import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDb, type Db } from '@onemcp/db';
import { createKms } from '@onemcp/shared';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { CONFIG, loadConfig, type GatewayConfig } from '../config/config.js';
import { BusService } from './bus.service.js';
import { createLogger } from './logger.js';
import { DB, KMS, LOGGER, REDIS, REDIS_SUB } from './tokens.js';

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    {
      provide: LOGGER,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) => createLogger(c.LOG_LEVEL),
    },
    {
      provide: REDIS,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) =>
        new Redis(c.REDIS_URL, { maxRetriesPerRequest: 2, enableAutoPipelining: true }),
    },
    {
      provide: REDIS_SUB,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) => new Redis(c.REDIS_URL, { maxRetriesPerRequest: null }),
    },
    {
      provide: DB,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) => createDb({ url: c.DATABASE_URL, max: 10 }),
    },
    {
      provide: KMS,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) =>
        c.KMS_LOCAL_MASTER_KEY || c.KMS_PROVIDER !== 'local'
          ? createKms({
              KMS_PROVIDER: c.KMS_PROVIDER,
              KMS_LOCAL_MASTER_KEY: c.KMS_LOCAL_MASTER_KEY,
              VAULT_ADDR: c.VAULT_ADDR,
              VAULT_TOKEN: c.VAULT_TOKEN,
              VAULT_TRANSIT_KEY: c.VAULT_TRANSIT_KEY,
              VAULT_TRANSIT_MOUNT: c.VAULT_TRANSIT_MOUNT,
              VAULT_NAMESPACE: c.VAULT_NAMESPACE,
            })
          : null,
    },
    BusService,
  ],
  exports: [CONFIG, LOGGER, REDIS, REDIS_SUB, DB, KMS, BusService],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(REDIS_SUB) private readonly sub: Redis,
    @Inject(DB) private readonly db: Db,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    this.redis.disconnect();
    this.sub.disconnect();
    await this.db
      .$disconnect()
      .catch((e: unknown) => this.log.warn({ err: e }, 'db disconnect failed'));
  }
}
