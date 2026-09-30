import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDb, type Db } from '@onemcp/db';
import { createKms } from '@onemcp/shared';
import { Redis } from 'ioredis';
import { CONFIG, loadConfig, type ApiConfig } from '../config/config.js';
import { createLogger } from './logger.js';
import { DB, KMS, LOGGER, REDIS } from './tokens.js';
import { BusService } from './bus.service.js';

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    { provide: LOGGER, inject: [CONFIG], useFactory: (c: ApiConfig) => createLogger(c.LOG_LEVEL) },
    {
      provide: REDIS,
      inject: [CONFIG],
      useFactory: (c: ApiConfig) => new Redis(c.REDIS_URL, { maxRetriesPerRequest: 2 }),
    },
    {
      provide: DB,
      inject: [CONFIG],
      useFactory: (c: ApiConfig) => createDb({ url: c.DATABASE_URL, max: 10 }),
    },
    {
      provide: KMS,
      inject: [CONFIG],
      useFactory: (c: ApiConfig) =>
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
  exports: [CONFIG, LOGGER, REDIS, DB, KMS, BusService],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(DB) private readonly db: Db,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    this.redis.disconnect();
    await this.db.$disconnect().catch(() => undefined);
  }
}
