import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Db } from '@onemcp/db';
import type { FastifyReply } from 'fastify';
import type { Redis } from 'ioredis';
import { Public } from '../common/auth.guard.js';
import { DB, REDIS } from '../infra/tokens.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Public()
  @Get('healthz')
  healthz() {
    return { status: 'ok' };
  }

  @Public()
  @Get('readyz')
  async readyz(@Res() reply: FastifyReply) {
    const t = <T>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_, r) => setTimeout(() => r(new Error('timeout')), 1500)),
      ]);
    const [pg, redis] = await Promise.allSettled([
      t(this.db.$queryRaw`SELECT 1`),
      t(this.redis.ping()),
    ]);
    const checks = {
      postgres: pg.status === 'fulfilled' ? 'ok' : 'down',
      redis: redis.status === 'fulfilled' ? 'ok' : 'down',
    };
    const ok = checks.postgres === 'ok' && checks.redis === 'ok';
    reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'not_ready', checks });
  }
}
