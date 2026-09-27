import { Controller, Get, Inject, Post, Query, Res } from '@nestjs/common';
import { verifyAuditChain, withOrg, withSystem, type Db } from '@onemcp/db';
import { Money } from '@onemcp/shared';
import type { FastifyReply } from 'fastify';
import { PlatformAdmin, Roles, Session } from '../common/auth.guard.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { DB } from '../infra/tokens.js';
import { InvoicingService } from '../workers/invoicing.service.js';
import { WorkersService } from '../workers/workers.service.js';

const usd = (v: bigint) => Money.toUsdString(v, { minDecimals: 2 });

@Controller('v1')
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(WorkersService) private readonly workers: WorkersService,
    @Inject(InvoicingService) private readonly invoicing: InvoicingService,
  ) {}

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
