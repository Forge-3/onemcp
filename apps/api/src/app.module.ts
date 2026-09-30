import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AdminController } from './admin/admin.controller.js';
import { AnalyticsController } from './admin/analytics.controller.js';
import { AnalyticsService } from './admin/analytics.service.js';
import { ConsoleController } from './admin/console.controller.js';
import { ConsoleService } from './admin/console.service.js';
import { AgentController } from './agent/agent.controller.js';
import { BillingController } from './billing/billing.controller.js';
import { LedgerService } from './billing/ledger.service.js';
import { StripeService } from './billing/stripe.service.js';
import { StripeWebhookController } from './billing/webhook.controller.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { CatalogAdminService } from './catalog/catalog.service.js';
import { AuthGuard } from './common/auth.guard.js';
import { AllExceptionsFilter } from './common/exception.filter.js';
import { CredentialsController } from './credentials/credentials.controller.js';
import { HealthController } from './health/health.controller.js';
import { ApiKeysController } from './identity/api-keys.controller.js';
import { AuthController } from './identity/auth.controller.js';
import { InvitationsController } from './identity/invitations.controller.js';
import { MfaService } from './identity/mfa.service.js';
import { InvitationsService } from './identity/invitations.service.js';
import { JwtService } from './identity/jwt.service.js';
import { OrgController } from './identity/org.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { MailerService } from './mail/mailer.service.js';
import { OAuthController } from './oauth/oauth.controller.js';
import { PoliciesController } from './policies/policies.controller.js';
import { UsageController } from './usage/usage.controller.js';
import { AlertsService } from './workers/alerts.service.js';
import { InvoicingService } from './workers/invoicing.service.js';
import { WorkersService } from './workers/workers.service.js';

@Module({
  imports: [InfraModule],
  controllers: [
    HealthController,
    AuthController,
    OrgController,
    InvitationsController,
    ApiKeysController,
    CredentialsController,
    PoliciesController,
    BillingController,
    StripeWebhookController,
    UsageController,
    CatalogController,
    AdminController,
    AnalyticsController,
    ConsoleController,
    OAuthController,
    AgentController,
  ],
  providers: [
    JwtService,
    InvitationsService,
    MfaService,
    MailerService,
    LedgerService,
    StripeService,
    CatalogAdminService,
    AnalyticsService,
    ConsoleService,
    AlertsService,
    InvoicingService,
    WorkersService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
