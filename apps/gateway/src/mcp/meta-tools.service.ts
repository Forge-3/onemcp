import { Inject, Injectable } from '@nestjs/common';
import {
  BalanceInput,
  CallInput,
  DescribeInput,
  hasScope,
  isAllowedByPolicy,
  Money,
  OnemcpError,
  SearchInput,
  type BalanceOutput,
  type CallOutput,
  type SearchCard,
  type SearchOutput,
} from '@onemcp/shared';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { AuthResult } from '../auth/auth.service.js';
import { BudgetService } from '../billing/budget.service.js';
import { CatalogService, isVisibleTo, type RuntimeCapability } from '../catalog/catalog.service.js';
import { EventsService } from '../events/events.service.js';
import { CredentialsService } from '../execution/credentials.service.js';
import { ExecutorService } from '../execution/executor.service.js';
import { LOGGER } from '../infra/tokens.js';
import { formatCost, priceCall } from '../execution/pricing.js';
import { McpUpstreamService } from '../adapters/mcp-upstream.service.js';
import { MetricsService } from '../observability/metrics.js';
import { span } from '../observability/tracing.js';
import { OrgService } from '../policy/org.service.js';
import { buildSearchEvent, searchOutcome } from './search-analytics.js';

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new OnemcpError(
      'INVALID_ARGS',
      `Invalid "${i.path.join('.') || 'input'}": ${i.message}.`,
    );
  }
  return r.data;
}

/** Business logic of the meta-tools; the MCP handler stays thin. */
@Injectable()
export class MetaToolsService {
  constructor(
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(OrgService) private readonly orgs: OrgService,
    @Inject(ExecutorService) private readonly executor: ExecutorService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(BudgetService) private readonly budget: BudgetService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(McpUpstreamService) private readonly mcp: McpUpstreamService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async dispatch(auth: AuthResult, name: string, args: unknown): Promise<unknown> {
    switch (name) {
      case 'onemcp_search':
        return this.search(auth, parse(SearchInput, args));
      case 'onemcp_describe':
        return this.describe(auth, parse(DescribeInput, args));
      case 'onemcp_call':
        return span('call', { tool: 'onemcp_call' }, () =>
          this.executor.call(auth, parse(CallInput, args)),
        );
      case 'onemcp_balance':
        parse(BalanceInput, args);
        return this.balance(auth);
      default:
        throw new OnemcpError('NOT_FOUND', `Unknown tool "${name}".`);
    }
  }

  private async cost(orgId: string, cap: RuntimeCapability): Promise<string> {
    if (cap.byok === 'forbidden' || cap.authType === 'none')
      return formatCost(priceCall(cap.pricing, 'platform', null).total);
    const has = await this.credentials.hasByok(orgId, cap);
    const fee = BigInt(cap.pricing.platform_fee_micros);
    if (cap.byok === 'required')
      return has ? (fee > 0n ? `byok+${formatCost(fee)}` : 'byok') : 'byok (add your key)';
    return formatCost(priceCall(cap.pricing, has ? 'byok' : 'platform', null).total);
  }

  async search(auth: AuthResult, input: SearchInput): Promise<SearchOutput> {
    const { ctx } = auth;
    if (!hasScope(ctx.scopes, 'search'))
      throw new OnemcpError('FORBIDDEN', 'Missing scope "search".');
    const org = await this.orgs.get(ctx.orgId);
    const f = input.filters;
    const maxCost = f?.max_cost_usd !== undefined ? Money.fromUsd(f.max_cost_usd.toFixed(6)) : null;
    const providers = f?.providers?.length ? new Set(f.providers) : null;
    const byokNames = await this.credentials.byokNames(ctx.orgId);
    // Sources this org cannot use right now (BYOK required, no key) rank lower, but stay discoverable.
    const usable = (c: RuntimeCapability) =>
      c.byok !== 'required' || byokNames.has(c.manifest.auth.credential ?? '');
    const index = this.catalog.searchIndex();
    const started = performance.now();
    const { hits, diag } = await this.metrics.time('search', 'search', () =>
      index.queryDetailed(input.query, {
        limit: input.limit ?? 5,
        filter: (c) => {
          if (!isVisibleTo(c, ctx.orgId)) return false;
          if (!isAllowedByPolicy(org, c.id)) return false;
          if (this.mcp.isBlocked(c.id)) return false;
          if (providers && !providers.has(c.providerSlug)) return false;
          if (f?.free_only && !c.free) return false;
          if (
            maxCost !== null &&
            c.byok !== 'required' &&
            priceCall(c.pricing, 'platform', null).total > maxCost
          )
            return false;
          return true;
        },
        boost: (c) =>
          (this.executor.breaker.isDegraded(c.providerSlug) ? 0.5 : 1) * (usable(c) ? 1 : 0.8),
      }),
    );
    const results: SearchCard[] = await Promise.all(
      hits.map(async ({ doc }) => {
        const card: SearchCard = {
          id: doc.id,
          summary: doc.summary,
          args: doc.argsHint,
          cost: await this.cost(ctx.orgId, doc),
        };
        const lat = this.executor.latencyHint(doc.id);
        if (lat) card.latency = lat;
        if (this.executor.breaker.isDegraded(doc.providerSlug)) card.status = 'degraded';
        return card;
      }),
    );
    this.metrics.calls.inc({ tool: 'onemcp_search', code: 'ok' });
    this.recordSearch({
      orgId: ctx.orgId,
      keyId: ctx.keyId,
      query: input.query,
      textAnalytics: org.searchTextAnalytics,
      resultCount: results.length,
      results: results.map((r) => r.id),
      topId: hits[0]?.doc.id ?? null,
      diag,
      // Narrowed by the agent or by org policy: an empty or weak result says nothing about the catalog.
      filtered:
        !!(f?.providers?.length || f?.free_only || f?.max_cost_usd !== undefined) ||
        org.allow.length > 0 ||
        org.deny.length > 0,
      latencyMs: Math.round(performance.now() - started),
      model: index.model,
    });
    return results.length
      ? { results, hint: 'Call with onemcp_call; use onemcp_describe only if args are unclear.' }
      : { results, hint: 'No match. Rephrase the query (English terms often work best).' };
  }

  /**
   * Demand analytics (OMCP-1302). Off the critical path and never allowed to fail a search: one Redis XADD,
   * no Postgres. The raw query is scrubbed inside `buildSearchEvent`; nothing here logs it.
   */
  private recordSearch(input: Parameters<typeof buildSearchEvent>[0]): void {
    try {
      const event = buildSearchEvent(input);
      this.metrics.searches.inc({ outcome: searchOutcome(event) });
      this.events.emit(event);
    } catch (e) {
      this.log.warn({ err: (e as Error).message }, 'search analytics failed');
    }
  }

  async describe(auth: AuthResult, input: DescribeInput): Promise<unknown> {
    const { ctx } = auth;
    if (!hasScope(ctx.scopes, 'describe') && !hasScope(ctx.scopes, 'search'))
      throw new OnemcpError('FORBIDDEN', 'Missing scope "describe".');
    const org = await this.orgs.get(ctx.orgId);
    const out: unknown[] = [];
    const missing: string[] = [];
    for (const id of input.ids) {
      const c = this.catalog.get(id, ctx.orgId);
      if (!c || !isAllowedByPolicy(org, id)) {
        missing.push(id);
        continue;
      }
      out.push({
        id: c.id,
        summary: c.summary,
        ...(c.cap.description ? { description: c.cap.description } : {}),
        input_schema: c.cap.input_schema,
        ...(c.cap.response.output_hint ? { output_hint: c.cap.response.output_hint } : {}),
        cost: await this.cost(ctx.orgId, c),
        cache_ttl_s: c.cacheTtlS,
        ...(c.cap.pagination ? { pagination: c.cap.pagination.style } : {}),
        ...(c.cap.examples?.length ? { example_args: c.cap.examples[0] } : {}),
      });
    }
    if (out.length === 0)
      throw new OnemcpError('NOT_FOUND', 'Unknown capability id(s); use onemcp_search.');
    return missing.length ? { capabilities: out, not_found: missing } : { capabilities: out };
  }

  async balance(auth: AuthResult): Promise<BalanceOutput> {
    const { ctx } = auth;
    if (!hasScope(ctx.scopes, 'balance'))
      throw new OnemcpError('FORBIDDEN', 'Missing scope "balance".');
    const org = await this.orgs.get(ctx.orgId);
    const b = await this.budget.balance(org, ctx.keyId);
    const usd = (v: bigint) => Money.toUsdString(v);
    const limits: NonNullable<BalanceOutput['limits']> = {};
    if (org.dailyLimitMicros !== null) limits.daily = usd(org.dailyLimitMicros);
    if (org.monthlyLimitMicros !== null) limits.monthly = usd(org.monthlyLimitMicros);
    if (org.billingMode === 'postpaid') limits.credit = usd(org.creditLimitMicros);
    return {
      balance: usd(b.wallet - b.held),
      mode: org.billingMode,
      today: usd(b.today),
      month: usd(b.month),
      ...(Object.keys(limits).length ? { limits } : {}),
    };
  }

  /** Exposed for tests: typed call. */
  call(auth: AuthResult, input: CallInput): Promise<CallOutput> {
    return this.executor.call(auth, input);
  }
}
