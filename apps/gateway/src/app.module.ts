import { Module } from '@nestjs/common';
import { AuthService } from './auth/auth.service.js';
import { BudgetService } from './billing/budget.service.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { CONFIG, type GatewayConfig } from './config/config.js';
import { SafeHttpClient } from '@onemcp/connector-sdk';
import { EventsService } from './events/events.service.js';
import { CredentialsService } from './execution/credentials.service.js';
import { ExecutorService } from './execution/executor.service.js';
import { SAFE_HTTP } from './egress/tokens.js';
import { McpUpstreamService } from './adapters/mcp-upstream.service.js';
import { RateLimiterService } from './execution/rate-limiter.service.js';
import { ResponseCacheService } from './execution/response-cache.service.js';
import { HealthController } from './health/health.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { McpController } from './mcp/mcp.controller.js';
import { MetaToolsService } from './mcp/meta-tools.service.js';
import { MetricsService } from './observability/metrics.js';
import { OrgService } from './policy/org.service.js';

@Module({
  imports: [InfraModule, CatalogModule],
  controllers: [McpController, HealthController],
  providers: [
    MetricsService,
    AuthService,
    OrgService,
    BudgetService,
    RateLimiterService,
    ResponseCacheService,
    CredentialsService,
    EventsService,
    ExecutorService,
    MetaToolsService,
    McpUpstreamService,
    {
      provide: SAFE_HTTP,
      inject: [CONFIG],
      useFactory: (c: GatewayConfig) =>
        new SafeHttpClient({
          allowHttp: c.EGRESS_ALLOW_HTTP,
          allowPrivate: c.EGRESS_ALLOW_PRIVATE.split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          proxyUrl: c.EGRESS_PROXY_URL,
        }),
    },
  ],
})
export class AppModule {}
