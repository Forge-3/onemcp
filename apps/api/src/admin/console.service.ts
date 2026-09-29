import { Inject, Injectable } from '@nestjs/common';
import { withSystem, type Db } from '@onemcp/db';
import { ApiError } from '../common/http-error.js';
import { DB } from '../infra/tokens.js';
import { trendPct } from './analytics.logic.js';

/**
 * Who is looking (OMCP-1307). `all` = platform admin, everything. `owner` = an API owner: only the
 * capabilities of connectors owned by that org. The scope is derived from the session, never from the request.
 */
export type ConsoleScope = { kind: 'all' } | { kind: 'owner'; orgId: string };

/** An API owner sees a query's text only when at least this many different orgs made it. */
export const OWNER_MIN_ORGS_FOR_QUERY_TEXT = 3;
/** A query counts as trending when it grew this much (second half of the window vs the first)… */
export const TRENDING_MIN_GROWTH_PCT = 50;
/** …and has at least this many impressions, so two searches doubling is not a "trend". */
export const TRENDING_MIN_IMPRESSIONS = 5;

const pct1 = (v: number) => Math.round(v * 1000) / 10;
const round2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

interface Window {
  since: Date;
  mid: Date;
  days: number;
}

interface CapRow {
  capability: string;
  impressions: number;
  orgs: number;
  avgPosition: number;
  recent: number;
  previous: number;
}
interface ClickRow {
  capability: string;
  clicks: number;
  avgPosition: number;
}
interface QueryRow {
  hash: string;
  query: string | null;
  impressions: number;
  clicks: number;
  orgs: number;
  avgPosition: number;
  recent: number;
  previous: number;
}

/** Search console for agents: impressions, clicks, CTR, average position and trends (Google-Search-Console style). */
@Injectable()
export class ConsoleService {
  constructor(@Inject(DB) private readonly db: Db) {}

  private window(days: number): Window {
    const now = Date.now();
    return {
      since: new Date(now - days * 86_400_000),
      mid: new Date(now - days * 43_200_000),
      days,
    };
  }

  /**
   * Capability ids the viewer may see. For an owner: exactly the capabilities of the connectors their org
   * owns; an org with none gets an EMPTY set, which must never widen to "everything".
   */
  private async scopeIds(scope: ConsoleScope): Promise<{ all: boolean; ids: string[] }> {
    if (scope.kind === 'all') return { all: true, ids: [] };
    const rows = await withSystem(
      this.db,
      'console: owned capabilities',
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT c."capabilityId" AS id
        FROM "Capability" c
        JOIN "ConnectorVersion" v ON v."id" = c."connectorVersionId"
        JOIN "Connector" cn ON cn."id" = v."connectorId"
        WHERE cn."ownerOrgId" = ${scope.orgId}`,
    );
    return { all: false, ids: rows.map((r) => r.id) };
  }

  /** Impressions, clicks, CTR, average position and a daily series for the whole scope. */
  async summary(scope: ConsoleScope, days: number) {
    const w = this.window(days);
    const { all, ids } = await this.scopeIds(scope);
    return withSystem(this.db, 'console: summary', async (tx) => {
      const [imp] = await tx.$queryRaw<
        {
          impressions: number;
          searches: number;
          avgPosition: number | null;
          recent: number;
          previous: number;
        }[]
      >`SELECT count(*)::int AS impressions, count(DISTINCT s."id")::int AS searches,
               avg(r.pos)::float AS "avgPosition",
               count(*) FILTER (WHERE s."createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE s."createdAt" < ${w.mid})::int AS previous
        FROM "SearchEvent" s, unnest(s."results") WITH ORDINALITY AS r(cap, pos)
        WHERE s."createdAt" >= ${w.since} AND (${all} OR r.cap = ANY(${ids}))`;
      const [clk] = await tx.$queryRaw<{ clicks: number; recent: number; previous: number }[]>`
        SELECT count(*)::int AS clicks,
               count(*) FILTER (WHERE "createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE "createdAt" < ${w.mid})::int AS previous
        FROM "SearchClick"
        WHERE "createdAt" >= ${w.since} AND (${all} OR "capabilityId" = ANY(${ids}))`;
      const dailyImp = await tx.$queryRaw<{ day: string; impressions: number }[]>`
        SELECT to_char(s."createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS impressions
        FROM "SearchEvent" s, unnest(s."results") AS r(cap)
        WHERE s."createdAt" >= ${w.since} AND (${all} OR r.cap = ANY(${ids}))
        GROUP BY 1 ORDER BY 1`;
      const dailyClk = await tx.$queryRaw<{ day: string; clicks: number }[]>`
        SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, count(*)::int AS clicks
        FROM "SearchClick"
        WHERE "createdAt" >= ${w.since} AND (${all} OR "capabilityId" = ANY(${ids}))
        GROUP BY 1 ORDER BY 1`;
      const clicks = new Map(dailyClk.map((d) => [d.day, d.clicks]));
      const impressions = imp?.impressions ?? 0;
      return {
        days,
        capabilities: all ? null : ids.length,
        impressions,
        impressionsTrendPct: trendPct(imp?.recent ?? 0, imp?.previous ?? 0),
        clicks: clk?.clicks ?? 0,
        clicksTrendPct: trendPct(clk?.recent ?? 0, clk?.previous ?? 0),
        ctrPct: impressions ? pct1((clk?.clicks ?? 0) / impressions) : 0,
        avgPosition: round2(imp?.avgPosition ?? null),
        daily: dailyImp.map((d) => ({
          day: d.day,
          impressions: d.impressions,
          clicks: clicks.get(d.day) ?? 0,
        })),
      };
    });
  }

  /** Per capability: how often it was returned, at which position, and how often it was then called. */
  async capabilities(scope: ConsoleScope, days: number, limit: number) {
    const w = this.window(days);
    const { all, ids } = await this.scopeIds(scope);
    const { caps, clicks } = await withSystem(this.db, 'console: capabilities', async (tx) => ({
      caps: await tx.$queryRaw<CapRow[]>`
        SELECT r.cap AS capability, count(*)::int AS impressions,
               count(DISTINCT s."orgId")::int AS orgs, avg(r.pos)::float AS "avgPosition",
               count(*) FILTER (WHERE s."createdAt" >= ${w.mid})::int AS recent,
               count(*) FILTER (WHERE s."createdAt" < ${w.mid})::int AS previous
        FROM "SearchEvent" s, unnest(s."results") WITH ORDINALITY AS r(cap, pos)
        WHERE s."createdAt" >= ${w.since} AND (${all} OR r.cap = ANY(${ids}))
        GROUP BY r.cap ORDER BY impressions DESC LIMIT ${limit}`,
      clicks: await tx.$queryRaw<ClickRow[]>`
        SELECT "capabilityId" AS capability, count(*)::int AS clicks, avg("position")::float AS "avgPosition"
        FROM "SearchClick"
        WHERE "createdAt" >= ${w.since} AND (${all} OR "capabilityId" = ANY(${ids}))
        GROUP BY "capabilityId"`,
    }));
    const byCap = new Map(clicks.map((c) => [c.capability, c]));
    return {
      days,
      rows: caps.map((c) => {
        const k = byCap.get(c.capability);
        return {
          capability: c.capability,
          impressions: c.impressions,
          clicks: k?.clicks ?? 0,
          ctrPct: pct1((k?.clicks ?? 0) / c.impressions),
          avgPosition: round2(c.avgPosition),
          avgClickPosition: round2(k?.avgPosition ?? null),
          activeOrgs: c.orgs,
          trendPct: trendPct(c.recent, c.previous),
        };
      }),
    };
  }

  /**
   * The searches that returned the scope's capabilities (optionally one capability). Position of a search =
   * the best position among the scope's capabilities in its results. For an API owner, text is shown only
   * for queries made by at least OWNER_MIN_ORGS_FOR_QUERY_TEXT orgs; the rest is summed into `other`.
   */
  async queries(
    scope: ConsoleScope,
    days: number,
    opts: { capability?: string; trending?: boolean; limit: number },
  ) {
    const w = this.window(days);
    const { all, ids } = await this.scopeIds(scope);
    if (opts.capability && !all && !ids.includes(opts.capability))
      // Same answer for "does not exist" and "belongs to someone else": no oracle for other owners' ids.
      throw new ApiError('NOT_FOUND', 'Capability not found.');
    const capFilter = opts.capability ?? null;
    const rows = await withSystem(
      this.db,
      'console: queries',
      (tx) =>
        tx.$queryRaw<QueryRow[]>`
        WITH hits AS (
          SELECT s."id", s."queryHash", s."queryNorm", s."orgId", s."createdAt", min(r.pos) AS pos
          FROM "SearchEvent" s, unnest(s."results") WITH ORDINALITY AS r(cap, pos)
          WHERE s."createdAt" >= ${w.since} AND s."queryHash" IS NOT NULL
            AND (${all} OR r.cap = ANY(${ids}))
            AND (${capFilter}::text IS NULL OR r.cap = ${capFilter})
          GROUP BY s."id")
        SELECT h."queryHash" AS hash,
               (array_agg(h."queryNorm" ORDER BY h."createdAt" DESC))[1] AS query,
               count(DISTINCT h."id")::int AS impressions,
               count(DISTINCT c."id")::int AS clicks,
               count(DISTINCT h."orgId")::int AS orgs,
               avg(h.pos)::float AS "avgPosition",
               count(DISTINCT h."id") FILTER (WHERE h."createdAt" >= ${w.mid})::int AS recent,
               count(DISTINCT h."id") FILTER (WHERE h."createdAt" < ${w.mid})::int AS previous
        FROM hits h
        LEFT JOIN "SearchClick" c ON c."searchEventId" = h."id"
          AND (${all} OR c."capabilityId" = ANY(${ids}))
          AND (${capFilter}::text IS NULL OR c."capabilityId" = ${capFilter})
        GROUP BY h."queryHash"
        ORDER BY impressions DESC LIMIT 500`,
    );

    const isOwner = scope.kind === 'owner';
    const view = rows.map((r) => {
      const growth = trendPct(r.recent, r.previous);
      const trending =
        r.impressions >= TRENDING_MIN_IMPRESSIONS &&
        (growth === null ? r.recent > 0 : growth >= TRENDING_MIN_GROWTH_PCT);
      return {
        id: `query:${r.hash}`,
        query: r.query,
        impressions: r.impressions,
        clicks: r.clicks,
        ctrPct: pct1(r.clicks / r.impressions),
        avgPosition: round2(r.avgPosition),
        activeOrgs: r.orgs,
        trendPct: growth,
        /** No baseline in the first half of the window: a query that just appeared. */
        isNew: r.previous === 0 && r.recent > 0,
        trending,
      };
    });
    const shown = view.filter((v, i) => !isOwner || rows[i]!.orgs >= OWNER_MIN_ORGS_FOR_QUERY_TEXT);
    const hidden = view.filter((v, i) => isOwner && rows[i]!.orgs < OWNER_MIN_ORGS_FOR_QUERY_TEXT);
    let out = shown;
    if (opts.trending)
      out = out
        .filter((v) => v.trending)
        .sort(
          (a, b) =>
            (b.trendPct ?? Infinity) - (a.trendPct ?? Infinity) || b.impressions - a.impressions,
        );
    return {
      days,
      rows: out.slice(0, opts.limit),
      // Owners: searches too rare to show without identifying a customer, counted but never named.
      other: isOwner
        ? {
            queries: hidden.length,
            impressions: hidden.reduce((n, v) => n + v.impressions, 0),
            clicks: hidden.reduce((n, v) => n + v.clicks, 0),
          }
        : null,
      minOrgsForText: isOwner ? OWNER_MIN_ORGS_FOR_QUERY_TEXT : null,
    };
  }
}
