import { Controller, Get, Inject, Query } from '@nestjs/common';
import { withOrg, type Db } from '@onemcp/db';
import { Money } from '@onemcp/shared';
import { Session } from '../common/auth.guard.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { DB } from '../infra/tokens.js';

const usd = (v: bigint) => Money.toUsdString(v, { minDecimals: 2 });

@Controller('v1/usage')
export class UsageController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Aggregates for charts: per day and per capability over the last N days, plus recent calls. */
  @Get()
  async summary(@Session() s: SessionClaims, @Query('days') daysQ?: string) {
    const days = Math.min(Math.max(Number(daysQ) || 30, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    return withOrg(this.db, s.orgId, async (tx) => {
      const daily = await tx.$queryRaw<
        { day: Date; calls: bigint; errors: bigint; cost: bigint; cached: bigint }[]
      >`
        SELECT date_trunc('day', "createdAt") AS day, count(*)::bigint AS calls,
               count(*) FILTER (WHERE status = 'error')::bigint AS errors,
               coalesce(sum("costMicros"), 0)::bigint AS cost,
               count(*) FILTER (WHERE cached)::bigint AS cached
        FROM "UsageEvent" WHERE "orgId" = ${s.orgId} AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`;
      const byCap = await tx.$queryRaw<
        {
          capabilityId: string;
          providerSlug: string;
          calls: bigint;
          errors: bigint;
          cost: bigint;
          p50: number | null;
          p95: number | null;
        }[]
      >`
        SELECT "capabilityId", "providerSlug", count(*)::bigint AS calls,
               count(*) FILTER (WHERE status = 'error')::bigint AS errors,
               coalesce(sum("costMicros"), 0)::bigint AS cost,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY "latencyMs") AS p50,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") AS p95
        FROM "UsageEvent" WHERE "orgId" = ${s.orgId} AND "createdAt" >= ${since}
        GROUP BY 1, 2 ORDER BY calls DESC LIMIT 50`;
      const recent = await tx.usageEvent.findMany({
        where: { orgId: s.orgId },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      const totals = daily.reduce(
        (a, d) => ({
          calls: a.calls + d.calls,
          cost: a.cost + d.cost,
          errors: a.errors + d.errors,
        }),
        { calls: 0n, cost: 0n, errors: 0n },
      );
      return {
        days,
        totals: {
          calls: Number(totals.calls),
          errors: Number(totals.errors),
          cost: usd(totals.cost),
        },
        daily: daily.map((d) => ({
          day: d.day.toISOString().slice(0, 10),
          calls: Number(d.calls),
          errors: Number(d.errors),
          cached: Number(d.cached),
          costMicros: d.cost.toString(),
          cost: usd(d.cost),
        })),
        byCapability: byCap.map((c) => ({
          capabilityId: c.capabilityId,
          provider: c.providerSlug,
          calls: Number(c.calls),
          errors: Number(c.errors),
          cost: usd(c.cost),
          p50Ms: c.p50 === null ? null : Math.round(c.p50),
          p95Ms: c.p95 === null ? null : Math.round(c.p95),
        })),
        recent: recent.map((r) => ({
          at: r.createdAt,
          capabilityId: r.capabilityId,
          status: r.status,
          errorCode: r.errorCode,
          latencyMs: r.latencyMs,
          cost: Money.toUsdString(r.costMicros, { minDecimals: 0 }),
          cached: r.cached,
          credentialMode: r.credentialMode,
        })),
      };
    });
  }
}
