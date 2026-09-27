import { Controller, Get, Header, Inject, Req, Res } from '@nestjs/common';
import type { Db } from '@onemcp/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { CatalogService } from '../catalog/catalog.service.js';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { DB, REDIS } from '../infra/tokens.js';
import { MetricsService } from '../observability/metrics.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
  ) {}

  @Get('healthz')
  healthz() {
    return { status: 'ok' };
  }

  @Get('readyz')
  async readyz(@Res() reply: FastifyReply): Promise<void> {
    const timeout = <T>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500)),
      ]);
    const [pg, redis] = await Promise.allSettled([
      timeout(this.db.$queryRaw`SELECT 1`),
      timeout(this.redis.ping()),
    ]);
    const checks = {
      postgres: pg.status === 'fulfilled' ? 'ok' : 'down',
      redis: redis.status === 'fulfilled' ? 'ok' : 'down',
      catalog: this.catalog.loadedAt ? `${this.catalog.size} capabilities` : 'loading',
    };
    const ok = checks.postgres === 'ok' && checks.redis === 'ok' && !!this.catalog.loadedAt;
    reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'not_ready', checks });
  }

  @Get('metrics')
  @Header('content-type', 'text/plain; version=0.0.4')
  async metricsEndpoint(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    if (
      this.cfg.METRICS_TOKEN &&
      req.headers.authorization !== `Bearer ${this.cfg.METRICS_TOKEN}`
    ) {
      reply.status(401).send('unauthorized');
      return;
    }
    reply
      .header('content-type', this.metrics.registry.contentType)
      .send(await this.metrics.registry.metrics());
  }
}
