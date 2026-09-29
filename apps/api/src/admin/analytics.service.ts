import { Inject, Injectable } from '@nestjs/common';
import { analyze } from '@onemcp/connector-sdk';
import { appendAudit, withSystem, type Db } from '@onemcp/db';
import { Money } from '@onemcp/shared';
import { z } from 'zod';
import { ApiError } from '../common/http-error.js';
import { DB } from '../infra/tokens.js';
import {
  aggregateTerms,
  gapPriority,
  gapSeverity,
  trendPct,
  type SearchRow,
  type TermGap,
} from './analytics.logic.js';

export const GAP_STATUSES = ['open', 'planned', 'covered', 'ignored'] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];
export type ApiGroupBy = 'provider' | 'capability' | 'tag';

/** Rows read for term analysis; a window with more searches is truncated (newest first) and flagged. */
const TERM_ROWS_LIMIT = 50_000;

export const GapTriage = z.object({
  status: z.enum(GAP_STATUSES),
  /** Task tracking the work, e.g. OMCP-1010. `null` clears it. */
  taskRef: z
    .string()
    .regex(/^OMCP-\d{3,5}$/, 'e.g. OMCP-1010')
    .nullable()
    .optional(),
  note: z.string().trim().max(500).nullable().optional(),
  /** Text shown for a new gap (scrubbed sample query or the term). */
  label: z.string().trim().min(1).max(160).optional(),
});
export const GAP_ID = /^(query:[0-9a-f]{16}|term:[\p{L}\p{N}_-]{3,40})$/u;

interface Window {
  now: Date;
  since: Date;
  /** Midpoint: "recent" is the second half of the window, "previous" the first. */
  mid: Date;
  days: number;
}

const usd = (v: bigint) => Money.toUsdString(v, { minDecimals: 4 });
const num = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

interface UsageGroupRow {
  key: string;
  provider: string | null;
  calls: number;
  orgs: number;
  errors: number;
  cached: number;
  cost: bigint;
  p50: number | null;
  p95: number | null;
  recent: number;
  previous: number;
}

/** Operator analytics (OMCP-1303): API usage and demand, agent searches and catalog gaps. Read-only SQL. */
@Injectable()
export class AnalyticsService {
  private vocab: { at: number; words: Set<string> } | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Stemmed words used by the current catalog (5 min cache). A search term inside it is not a catalog gap. */
  private async catalogVocabulary(): Promise<Set<string>> {
    if (this.vocab && Date.now() - this.vocab.at < 300_000) return this.vocab.words;
    const rows = await withSystem(
      this.db,
      'analytics: catalog vocabulary',
      (tx) =>
        tx.$queryRaw<{ text: string }[]>`
        SELECT concat_ws(' ', c."capabilityId", c."title", c."summary", array_to_string(c."tags", ' '),
                         c."providerSlug") AS text
        FROM "Capability" c JOIN "Connector" cn ON cn."currentVersionId" = c."connectorVersionId"`,
    );
    const words = new Set<string>();
    for (const r of rows) for (const t of analyze(r.text.replace(/[._]/g, ' '))) words.add(t);
    this.vocab = { at: Date.now(), words };
    return words;
  }

  private window(days: number): Window {
    const now = new Date();
    return {
      now,
      since: new Date(now.getTime() - days * 86_400_000),
      mid: new Date(now.getTime() - days * 43_200_000),
      days,
    };
  }

  async overview(days: number) {
    const w = this.window(days);
    return withSystem(this.db, 'analytics: overview', async (tx) => {
      const [u] = await tx.$queryRaw<
        {
          calls: number;
          errors: number;
          cached: number;
          cost: bigint;
          orgs: number;
          p95: number | null;
          recent: number;
          previous: number;
        }[]
      >`SELECT count(*)::int AS calls,
               count(*) FILTER (WHERE "status" = 'error')::int AS errors,
               count(*) FILTER (WHERE "cached")::int AS cached,
               coalesce(sum("costMicros"), 0)::bigint AS cost,
               count(DISTINCT "orgId")::int AS orgs,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") AS p95,
               count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous
        FROM "UsageEvent" WHERE "createdAt" >= ${w.since}`;
      const [s] = await tx.$queryRaw<
        {
          searches: number;
          orgs: number;
          gaps: number;
          filtered: number;
          withoutText: number;
          recent: number;
          previous: number;
        }[]
      >`SELECT count(*)::int AS searches,
               count(DISTINCT "orgId")::int AS orgs,
               count(*) FILTER (WHERE "weak" AND NOT "filtered")::int AS gaps,
               count(*) FILTER (WHERE "filtered")::int AS filtered,
               count(*) FILTER (WHERE "queryNorm" IS NULL)::int AS "withoutText",
               count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous
        FROM "SearchEvent" WHERE "createdAt" >= ${w.since}`;
      const dailyUsage = await tx.$queryRaw<{ day: string; calls: number; errors: number }[]>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS calls,
               count(*) FILTER (WHERE "status" = 'error')::int AS errors
        FROM "UsageEvent" WHERE "createdAt" >= ${w.since} GROUP BY 1 ORDER BY 1`;
      const dailySearch = await tx.$queryRaw<{ day: string; searches: number; gaps: number }[]>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS searches,
               count(*) FILTER (WHERE "weak" AND NOT "filtered")::int AS gaps
        FROM "SearchEvent" WHERE "createdAt" >= ${w.since} GROUP BY 1 ORDER BY 1`;
      const openGaps = await tx.catalogGap.count({
        where: { status: { in: ['open', 'planned'] } },
      });
      return {
        days,
        usage: {
          calls: u!.calls,
          callsTrendPct: trendPct(u!.recent, u!.previous),
          activeOrgs: u!.orgs,
          errorRatePct: u!.calls ? Math.round((u!.errors / u!.calls) * 1000) / 10 : 0,
          cachedPct: u!.calls ? Math.round((u!.cached / u!.calls) * 1000) / 10 : 0,
          p95Ms: num(u!.p95),
          cost: usd(u!.cost),
        },
        searches: {
          total: s!.searches,
          trendPct: trendPct(s!.recent, s!.previous),
          activeOrgs: s!.orgs,
          missedPct: s!.searches ? Math.round((s!.gaps / s!.searches) * 1000) / 10 : 0,
          filtered: s!.filtered,
          withoutText: s!.withoutText,
        },
        triagedGaps: openGaps,
        daily: { usage: dailyUsage, searches: dailySearch },
      };
    });
  }

  /** Usage and demand per provider, capability or tag ("technology"). */
  async apis(days: number, groupBy: ApiGroupBy) {
    const w = this.window(days);
    const rows = await withSystem(this.db, 'analytics: apis', (tx) => {
      if (groupBy === 'capability')
        return tx.$queryRaw<UsageGroupRow[]>`
          SELECT "capabilityId" AS key, min("providerSlug") AS provider, count(*)::int AS calls,
                 count(DISTINCT "orgId")::int AS orgs,
                 count(*) FILTER (WHERE "status" = 'error')::int AS errors,
                 count(*) FILTER (WHERE "cached")::int AS cached,
                 coalesce(sum("costMicros"), 0)::bigint AS cost,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY "latencyMs") AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") AS p95,
                 count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
                 count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous
          FROM "UsageEvent" WHERE "createdAt" >= ${w.since}
          GROUP BY 1 ORDER BY calls DESC LIMIT 200`;
      if (groupBy === 'tag')
        return tx.$queryRaw<UsageGroupRow[]>`
          WITH caps AS (
            SELECT DISTINCT ON (c."capabilityId") c."capabilityId" AS id, c."tags" AS tags
            FROM "Capability" c JOIN "ConnectorVersion" v ON v."id" = c."connectorVersionId"
            ORDER BY c."capabilityId", v."version" DESC)
          SELECT t AS key, NULL::text AS provider, count(*)::int AS calls,
                 count(DISTINCT u."orgId")::int AS orgs,
                 count(*) FILTER (WHERE u."status" = 'error')::int AS errors,
                 count(*) FILTER (WHERE u."cached")::int AS cached,
                 coalesce(sum(u."costMicros"), 0)::bigint AS cost,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY u."latencyMs") AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY u."latencyMs") AS p95,
                 count(*) FILTER (WHERE u."createdAt" >= ${w.mid})::int AS recent,
                 count(*) FILTER (WHERE u."createdAt" < ${w.mid})::int AS previous
          FROM "UsageEvent" u JOIN caps ON caps.id = u."capabilityId", unnest(caps.tags) AS t
          WHERE u."createdAt" >= ${w.since}
          GROUP BY 1 ORDER BY calls DESC LIMIT 200`;
      return tx.$queryRaw<UsageGroupRow[]>`
        SELECT "providerSlug" AS key, "providerSlug" AS provider, count(*)::int AS calls,
               count(DISTINCT "orgId")::int AS orgs,
               count(*) FILTER (WHERE "status" = 'error')::int AS errors,
               count(*) FILTER (WHERE "cached")::int AS cached,
               coalesce(sum("costMicros"), 0)::bigint AS cost,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY "latencyMs") AS p50,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") AS p95,
               count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous
        FROM "UsageEvent" WHERE "createdAt" >= ${w.since}
        GROUP BY 1 ORDER BY calls DESC LIMIT 200`;
    });
    return {
      days,
      groupBy,
      rows: rows.map((r) => ({
        key: r.key,
        provider: r.provider,
        calls: r.calls,
        activeOrgs: r.orgs,
        errorRatePct: r.calls ? Math.round((r.errors / r.calls) * 1000) / 10 : 0,
        cachedPct: r.calls ? Math.round((r.cached / r.calls) * 1000) / 10 : 0,
        p50Ms: num(r.p50),
        p95Ms: num(r.p95),
        cost: usd(r.cost),
        trendPct: trendPct(r.recent, r.previous),
      })),
    };
  }

  /** Most frequent (scrubbed) searches, grouped by query fingerprint. */
  async searches(days: number, limit: number) {
    const w = this.window(days);
    const rows = await withSystem(
      this.db,
      'analytics: searches',
      (tx) =>
        tx.$queryRaw<
          {
            hash: string;
            searches: number;
            orgs: number;
            sample: string | null;
            avgResults: number;
            missedShare: number;
            avgCosine: number;
            avgBm25: number;
            topId: string | null;
            lastSeen: Date;
          }[]
        >`SELECT "queryHash" AS hash, count(*)::int AS searches,
                 count(DISTINCT "orgId")::int AS orgs,
                 (array_agg("queryNorm" ORDER BY "createdAt" DESC))[1] AS sample,
                 avg("resultCount")::float AS "avgResults",
                 (count(*) FILTER (WHERE "weak" AND NOT "filtered"))::float / count(*) AS "missedShare",
                 avg("topCosine")::float AS "avgCosine", avg("topBm25")::float AS "avgBm25",
                 mode() WITHIN GROUP (ORDER BY "topId") AS "topId",
                 max("createdAt") AS "lastSeen"
          FROM "SearchEvent"
          WHERE "createdAt" >= ${w.since} AND "queryHash" IS NOT NULL
          GROUP BY "queryHash" ORDER BY searches DESC, "lastSeen" DESC LIMIT ${limit}`,
    );
    return {
      days,
      rows: rows.map((r) => ({
        id: `query:${r.hash}`,
        query: r.sample,
        searches: r.searches,
        activeOrgs: r.orgs,
        avgResults: num(r.avgResults),
        missedPct: Math.round(r.missedShare * 1000) / 10,
        avgCosine: Math.round(r.avgCosine * 1000) / 1000,
        avgBm25: num(r.avgBm25),
        topResult: r.topId,
        lastSeen: r.lastSeen,
      })),
    };
  }

  /**
   * Ranking of what agents look for and the catalog cannot answer: whole queries (by fingerprint) and
   * distinctive terms. Searches narrowed by filters or org policy are excluded.
   */
  async gaps(days: number, statuses: GapStatus[], limit: number) {
    const w = this.window(days);
    const { queries, termRows } = await withSystem(this.db, 'analytics: gaps', async (tx) => {
      const queries = await tx.$queryRaw<
        {
          hash: string;
          searches: number;
          orgs: number;
          empty: number;
          recent: number;
          previous: number;
          first: Date;
          last: Date;
          sample: string | null;
          topId: string | null;
        }[]
      >`SELECT "queryHash" AS hash, count(*)::int AS searches,
               count(DISTINCT "orgId")::int AS orgs,
               count(*) FILTER (WHERE "resultCount" = 0)::int AS empty,
               count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous,
               min("createdAt") AS first, max("createdAt") AS last,
               (array_agg("queryNorm" ORDER BY "createdAt" DESC))[1] AS sample,
               mode() WITHIN GROUP (ORDER BY "topId") AS "topId"
        FROM "SearchEvent"
        WHERE "createdAt" >= ${w.since} AND "weak" AND NOT "filtered" AND "queryHash" IS NOT NULL
        GROUP BY "queryHash" ORDER BY searches DESC LIMIT 300`;
      const termRows = await tx.$queryRaw<SearchRow[]>`
        SELECT "queryNorm", "orgId", "weak", "resultCount", "createdAt"
        FROM "SearchEvent"
        WHERE "createdAt" >= ${w.since} AND NOT "filtered" AND "queryNorm" IS NOT NULL
        ORDER BY "createdAt" DESC LIMIT ${TERM_ROWS_LIMIT}`;
      return { queries, termRows };
    });
    const terms = aggregateTerms(termRows, w.mid, {
      limit: 300,
      known: await this.catalogVocabulary(),
    });

    const ids = [...queries.map((q) => `query:${q.hash}`), ...terms.map((t) => `term:${t.term}`)];
    const triage = new Map(
      (
        await withSystem(this.db, 'analytics: gap triage', (tx) =>
          tx.catalogGap.findMany({ where: { id: { in: ids } } }),
        )
      ).map((g) => [g.id, g]),
    );
    const view = (id: string) => {
      const t = triage.get(id);
      return {
        status: (t?.status ?? 'open') as GapStatus,
        taskRef: t?.taskRef ?? null,
        note: t?.note ?? null,
      };
    };
    const keep = (id: string) => statuses.includes(view(id).status);

    const queryGaps = queries
      .map((q) => {
        const id = `query:${q.hash}`;
        const severity = gapSeverity(q.searches, q.empty);
        return {
          id,
          kind: 'query' as const,
          label: q.sample ?? id,
          searches: q.searches,
          activeOrgs: q.orgs,
          emptyPct: Math.round((q.empty / q.searches) * 1000) / 10,
          trendPct: trendPct(q.recent, q.previous),
          firstSeen: q.first,
          lastSeen: q.last,
          closestMatch: q.topId,
          priority: gapPriority({
            searches: q.searches,
            distinctOrgs: q.orgs,
            severity,
            recent: q.recent,
            previous: q.previous,
          }),
          ...view(id),
        };
      })
      .filter((g) => keep(g.id))
      .sort((a, b) => b.priority - a.priority)
      .slice(0, limit);

    const termGaps = terms
      .map((t: TermGap) => {
        const id = `term:${t.term}`;
        return {
          id,
          kind: 'term' as const,
          label: t.term,
          searches: t.searches,
          activeOrgs: t.distinctOrgs,
          emptyPct: Math.round((t.empty / t.searches) * 1000) / 10,
          weakShare: t.weakShare,
          trendPct: trendPct(t.recent, t.previous),
          firstSeen: t.firstSeen,
          lastSeen: t.lastSeen,
          samples: t.samples,
          priority: t.priority,
          ...view(id),
        };
      })
      .filter((g) => keep(g.id))
      .slice(0, limit);

    return {
      days,
      truncated: termRows.length >= TERM_ROWS_LIMIT,
      queries: queryGaps,
      terms: termGaps,
    };
  }

  /** Operator triage of one gap (status, task reference, note); audited. */
  async triage(actor: string, id: string, input: z.infer<typeof GapTriage>) {
    if (!GAP_ID.test(id)) throw new ApiError('BAD_REQUEST', 'Invalid gap id.');
    const kind = id.startsWith('query:') ? 'query' : 'term';
    return withSystem(this.db, 'analytics: triage gap', async (tx) => {
      const patch = {
        status: input.status,
        ...(input.taskRef !== undefined ? { taskRef: input.taskRef } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        updatedBy: actor,
      };
      const gap = await tx.catalogGap.upsert({
        where: { id },
        update: { ...patch, ...(input.label ? { label: input.label } : {}) },
        create: {
          id,
          kind,
          label: input.label ?? id.slice(id.indexOf(':') + 1),
          ...patch,
        },
      });
      await appendAudit(tx, {
        orgId: null,
        actor,
        action: 'catalog.gap_triaged',
        target: id,
        payload: { status: gap.status, taskRef: gap.taskRef },
      });
      return { id: gap.id, status: gap.status, taskRef: gap.taskRef, note: gap.note };
    });
  }
}
