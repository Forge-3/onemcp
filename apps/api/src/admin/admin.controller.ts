import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { appendAudit, verifyAuditChain, withOrg, withSystem, type Db } from '@onemcp/db';
import { Money } from '@onemcp/shared';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { LedgerService } from '../billing/ledger.service.js';
import { PlatformAdmin, Roles, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { MfaService } from '../identity/mfa.service.js';
import { DB } from '../infra/tokens.js';
import { InvoicingService } from '../workers/invoicing.service.js';
import { WorkersService } from '../workers/workers.service.js';

const usd = (v: bigint) => Money.toUsdString(v, { minDecimals: 2 });

const CreditGrant = z.object({
  amountUsd: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'amount in USD, e.g. "50" or "12.50"')
    .transform((v) => Money.fromUsd(v))
    .refine((m) => m > 0n && m <= Money.fromUsd('100000'), 'between $0.01 and $100,000'),
  reason: z.string().trim().min(3).max(200),
  /** Operator-chosen key: repeating a request with the same key never credits twice. */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/, '8–100 chars [A-Za-z0-9._:-]'),
});

@Controller('v1')
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(WorkersService) private readonly workers: WorkersService,
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {}

  /**
   * Operator credit grant (OMCP-1107): pilots, goodwill, invoices paid outside Stripe.
   * Ledger: `promo_credit −X` / `wallet|receivable(org) +X`, idempotent per (org, idempotencyKey).
   */
  @PlatformAdmin()
  @Post('admin/orgs/:orgId/credits')
  async grantCredit(
    @Session() s: SessionClaims,
    @Param('orgId') orgId: string,
    @Body() body: unknown,
  ) {
    const b = parseBody(CreditGrant, body);
    const txKey = `grant:${orgId}:${b.idempotencyKey}`;
    const result = await withSystem(this.db, 'admin credit grant', async (tx) => {
      const org = await tx.org.findUnique({ where: { id: orgId } });
      if (!org) throw new ApiError('NOT_FOUND', 'Organization not found.');
      const created = await this.ledger.moveFunds(tx, {
        orgId,
        txKey,
        kind: 'credit_grant',
        amount: b.amountUsd,
        account: org.billingMode === 'postpaid' ? 'receivable' : 'wallet',
        source: 'promo_credit',
        metadata: { reason: b.reason, grantedBy: s.userId },
      });
      if (created) {
        await appendAudit(tx, {
          orgId,
          actor: `user:${s.userId}`,
          action: 'billing.credit_granted',
          target: txKey,
          payload: { amountMicros: b.amountUsd.toString(), reason: b.reason },
        });
      }
      return { created };
    });
    if (result.created) await this.ledger.mirror(orgId, txKey, b.amountUsd);
    const balance = await this.ledger.balance(orgId);
    return {
      credited: result.created ? usd(b.amountUsd) : usd(0n),
      duplicate: !result.created,
      balance: usd(balance.ledgerMicros),
    };
  }

  /**
   * Removes a user's second factor (lost device and recovery codes). Audited; an operator cannot reset their
   * own factor here, so one compromised admin session cannot quietly downgrade itself.
   */
  @PlatformAdmin()
  @Delete('admin/users/:userId/mfa')
  async resetMfa(@Session() s: SessionClaims, @Param('userId') userId: string) {
    if (userId === s.userId)
      throw new ApiError('FORBIDDEN', 'Use the recovery flow for your own account.');
    const removed = await this.mfa.reset(userId);
    if (!removed) throw new ApiError('NOT_FOUND', 'That user has no second factor.');
    await withSystem(this.db, 'admin mfa reset audit', (tx) =>
      appendAudit(tx, {
        orgId: null,
        actor: `user:${s.userId}`,
        action: 'user.mfa_reset',
        target: userId,
        payload: {},
      }),
    );
    return { ok: true };
  }

  /**
   * Per-org opt-out of search TEXT analytics (OMCP-1302), e.g. for regulated customers. Turning it off also
   * erases the text and hash already stored for the org; counters and relevance signals stay. The gateway
   * caches org settings for up to 30 s.
   */
  @PlatformAdmin()
  @Put('admin/orgs/:orgId/search-analytics')
  async setSearchAnalytics(
    @Session() s: SessionClaims,
    @Param('orgId') orgId: string,
    @Body() body: unknown,
  ) {
    const b = parseBody(z.object({ enabled: z.boolean() }), body);
    return withSystem(this.db, 'admin search analytics opt-out', async (tx) => {
      const org = await tx.org.findUnique({ where: { id: orgId } });
      if (!org) throw new ApiError('NOT_FOUND', 'Organization not found.');
      await tx.org.update({ where: { id: orgId }, data: { searchTextAnalytics: b.enabled } });
      let erased = 0;
      if (!b.enabled) {
        erased = (
          await tx.searchEvent.updateMany({
            where: { orgId, OR: [{ queryNorm: { not: null } }, { queryHash: { not: null } }] },
            data: { queryNorm: null, queryHash: null },
          })
        ).count;
      }
      await appendAudit(tx, {
        orgId,
        actor: `user:${s.userId}`,
        action: 'org.search_analytics_changed',
        target: orgId,
        payload: { enabled: b.enabled, erased },
      });
      return { enabled: b.enabled, erased };
    });
  }

  /** Margin report per provider from capture transactions (OMCP-506). */
  @PlatformAdmin()
  @Get('admin/reports/margin')
  async margin(@Query('days') daysQ?: string) {
    const days = Math.min(Math.max(Number(daysQ) || 30, 1), 366);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await withSystem(
      this.db,
      'admin margin report',
      (tx) =>
        tx.$queryRaw<{ provider: string; calls: bigint; revenue: bigint; upstream: bigint }[]>`
        SELECT t."metadata"->>'providerSlug' AS provider, count(DISTINCT t."id")::bigint AS calls,
               coalesce(sum(-e."amountMicros") FILTER (WHERE a."type" IN ('wallet','receivable')), 0)::bigint AS revenue,
               coalesce(sum(e."amountMicros") FILTER (WHERE a."type" = 'upstream_cost'), 0)::bigint AS upstream
        FROM "LedgerTransaction" t
        JOIN "LedgerEntry" e ON e."txId" = t."id"
        JOIN "LedgerAccount" a ON a."id" = e."accountId"
        WHERE t."kind" = 'capture' AND t."createdAt" >= ${since}
        GROUP BY 1 ORDER BY revenue DESC`,
    );
    return rows.map((r) => ({
      provider: r.provider,
      calls: Number(r.calls),
      billed: usd(r.revenue),
      upstreamCost: usd(r.upstream),
      margin: usd(r.revenue - r.upstream),
      marginPct:
        r.revenue > 0n ? Number(((r.revenue - r.upstream) * 10_000n) / r.revenue) / 100 : null,
    }));
  }

  @PlatformAdmin()
  @Get('admin/orgs')
  async orgs() {
    const orgs = await withSystem(this.db, 'admin orgs list', (tx) =>
      tx.org.findMany({
        orderBy: { createdAt: 'asc' },
        include: { _count: { select: { memberships: true, apiKeys: true } } },
      }),
    );
    return orgs.map((o) => ({
      id: o.id,
      name: o.name,
      slug: o.slug,
      billingMode: o.billingMode,
      status: o.status,
      members: o._count.memberships,
      keys: o._count.apiKeys,
      createdAt: o.createdAt,
    }));
  }

  /** Verify the audit hash chain (OMCP-901). */
  @PlatformAdmin()
  @Get('admin/audit/verify')
  async verify() {
    const r = await withSystem(this.db, 'audit verify', (tx) => verifyAuditChain(tx));
    return { ...r, brokenAtSeq: r.brokenAtSeq?.toString() };
  }

  @PlatformAdmin()
  @Post('admin/jobs/reconcile')
  reconcile() {
    return this.workers.reconcile();
  }

  @PlatformAdmin()
  @Post('admin/jobs/sweep')
  async sweep() {
    return { released: await this.workers.sweepExpired() };
  }

  @PlatformAdmin()
  @Post('admin/jobs/invoicing')
  async invoice() {
    return { created: await this.invoicing.runMonthly() };
  }

  /** Org audit trail; `format=jsonl` → SIEM export. */
  @Roles('owner', 'admin')
  @Get('audit')
  async audit(
    @Session() s: SessionClaims,
    @Res() reply: FastifyReply,
    @Query('format') format?: string,
    @Query('limit') limitQ?: string,
  ) {
    const limit = Math.min(Math.max(Number(limitQ) || 100, 1), format === 'jsonl' ? 100_000 : 500);
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.auditEvent.findMany({ where: { orgId: s.orgId }, orderBy: { seq: 'desc' }, take: limit }),
    );
    const out = rows.map((r) => ({
      seq: r.seq.toString(),
      at: r.createdAt,
      actor: r.actor,
      action: r.action,
      target: r.target,
      payload: r.payload,
      hash: r.hash,
      prevHash: r.prevHash,
    }));
    if (format === 'jsonl') {
      reply
        .header('content-type', 'application/x-ndjson')
        .header('content-disposition', 'attachment; filename="onemcp-audit.jsonl"')
        .send(out.map((o) => JSON.stringify(o)).join('\n'));
      return;
    }
    reply.send(out);
  }
}
