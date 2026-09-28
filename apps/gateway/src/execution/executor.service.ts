import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { buildRequest, RequestBuildError, redactUrl } from '@onemcp/connector-sdk';
import {
  billingKeys,
  DEFAULT_AGENT_FORMAT,
  DEFAULT_MAX_TOKENS,
  hasScope,
  isAllowedByPolicy,
  OnemcpError,
  type AgentFormat,
  type CallInput,
  type CallOutput,
  type HandoffOutput,
  type RequestContext,
} from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { AuthResult } from '../auth/auth.service.js';
import { BudgetService, type Reservation } from '../billing/budget.service.js';
import { CatalogService, type RuntimeCapability } from '../catalog/catalog.service.js';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { EgressError, SafeHttpClient } from '@onemcp/connector-sdk';
import { McpUpstreamService } from '../adapters/mcp-upstream.service.js';
import { SAFE_HTTP } from '../egress/tokens.js';
import { EventsService } from '../events/events.service.js';
import { LOGGER, REDIS } from '../infra/tokens.js';
import { MetricsService } from '../observability/metrics.js';
import { span } from '../observability/tracing.js';
import { OrgService, type OrgInfo } from '../policy/org.service.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { CredentialsService } from './credentials.service.js';
import { countUnits, formatCost, priceCall, type CredentialMode } from './pricing.js';
import { RateLimiterService, type Bucket } from './rate-limiter.service.js';
import { ResponseCacheService } from './response-cache.service.js';
import { decodeCursor, selectResponse, shape, type Selected } from './response-shaper.js';

function firstAjvError(cap: RuntimeCapability): string {
  const e = cap.validate.errors?.[0];
  if (!e) return 'Invalid arguments.';
  const where = e.instancePath
    ? e.instancePath.slice(1).replace(/\//g, '.')
    : ((e.params as { missingProperty?: string }).missingProperty ?? 'args');
  return `Invalid argument "${where}": ${e.message ?? 'invalid'}. See onemcp_describe.`;
}

/**
 * `onemcp_call` in proxy mode (ARCHITECTURE.md §3.2):
 * authz → policy → validate → rate limit → cache → reserve → adapter → shape → capture|release → usage.
 */
@Injectable()
export class ExecutorService {
  readonly breaker = new CircuitBreaker();
  private readonly latency = new Map<string, number>();

  constructor(
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(OrgService) private readonly orgs: OrgService,
    @Inject(BudgetService) private readonly budget: BudgetService,
    @Inject(RateLimiterService) private readonly limiter: RateLimiterService,
    @Inject(ResponseCacheService) private readonly cache: ResponseCacheService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(SAFE_HTTP) private readonly http: SafeHttpClient,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(McpUpstreamService) private readonly mcp: McpUpstreamService,
  ) {
    this.mcp.breaker = this.breaker;
  }

  /** Observed median-ish latency for search cards ("~180ms"). */
  latencyHint(id: string): string | undefined {
    const v = this.latency.get(id);
    return v === undefined ? undefined : `~${Math.round(v / 10) * 10}ms`;
  }

  private observeLatency(id: string, ms: number): void {
    const prev = this.latency.get(id);
    this.latency.set(id, prev === undefined ? ms : prev * 0.8 + ms * 0.2);
  }

  /** Capability visible to this request (published, allowed by policy). */
  async resolveCapability(
    ctx: RequestContext,
    id: string,
  ): Promise<{ cap: RuntimeCapability; org: OrgInfo }> {
    const cap = this.catalog.get(id);
    if (!cap) throw new OnemcpError('NOT_FOUND', `Unknown capability "${id}"; use onemcp_search.`);
    const org = await this.orgs.get(ctx.orgId);
    if (!isAllowedByPolicy(org, id)) {
      this.events.emit({
        type: 'audit',
        orgId: ctx.orgId,
        actor: ctx.keyId ?? ctx.userId ?? 'unknown',
        action: 'call.denied_by_policy',
        target: id,
        payload: {},
        at: new Date().toISOString(),
      });
      throw new OnemcpError(
        'FORBIDDEN',
        `Capability "${id}" is blocked by your organization policy.`,
      );
    }
    return { cap, org };
  }

  async call(
    auth: AuthResult,
    input: CallInput,
    format: AgentFormat = DEFAULT_AGENT_FORMAT,
  ): Promise<CallOutput> {
    const { ctx } = auth;
    const started = performance.now();
    if (!hasScope(ctx.scopes, 'call', input.id))
      throw new OnemcpError('FORBIDDEN', `Missing scope to call "${input.id}".`);
    const { cap, org } = await this.resolveCapability(ctx, input.id);
    if (org.status === 'suspended')
      throw new OnemcpError('FORBIDDEN', 'Organization is suspended.');
    if (input.mode === 'handoff') return this.handoff(ctx, cap) as unknown as CallOutput;

    // Idempotency: replay the stored result instead of calling (and charging) twice.
    const idemKey = input.idempotency_key
      ? billingKeys.idempotency(ctx.orgId, `${input.id}:${input.idempotency_key}`)
      : null;
    if (idemKey) {
      const ok = await this.redis.set(idemKey, 'pending', 'PX', 120_000, 'NX');
      if (!ok) {
        const prev = await this.redis.get(idemKey);
        if (prev && prev !== 'pending') return JSON.parse(prev) as CallOutput;
        throw new OnemcpError('RATE_LIMITED', 'A call with this idempotency_key is in progress.', {
          retryAfterS: 1,
        });
      }
    }
    try {
      const out = await this.execute(auth, input, cap, org, started, format);
      if (idemKey) await this.redis.set(idemKey, JSON.stringify(out), 'EX', 86_400);
      return out;
    } catch (e) {
      if (idemKey) await this.redis.del(idemKey);
      throw e;
    }
  }

  private async execute(
    auth: AuthResult,
    input: CallInput,
    cap: RuntimeCapability,
    org: OrgInfo,
    started: number,
    format: AgentFormat,
  ): Promise<CallOutput> {
    const { ctx } = auth;
    const args: Record<string, unknown> = structuredClone(input.args ?? {});
    await this.metrics.time('validate', 'call', async () => {
      if (!cap.validate(args)) throw new OnemcpError('INVALID_ARGS', firstAjvError(cap));
    });

    const buckets: Bucket[] = [{ key: `org:${ctx.orgId}`, rps: this.cfg.GATEWAY_ORG_RPS }];
    if (ctx.keyId) buckets.push({ key: `key:${ctx.keyId}`, rps: this.cfg.GATEWAY_KEY_RPS });
    await this.metrics.time('ratelimit', 'call', () => this.limiter.check(buckets));

    const credential = await this.credentials.resolve(ctx.orgId, cap);
    const mode: CredentialMode = credential?.mode ?? 'none';
    if (org.status === 'restricted' && !(cap.free || mode === 'byok')) {
      throw new OnemcpError(
        'FORBIDDEN',
        'Organization is restricted to free sources (negative balance or dispute).',
      );
    }

    const cursor = decodeCursor(input.cursor ?? null);
    const page = cursor?.p;
    const maxTokens = input.max_tokens ?? DEFAULT_MAX_TOKENS;
    const cacheKey = this.cache.key({
      capabilityId: cap.id,
      manifestHash: cap.manifestHash,
      args,
      page,
      mode,
      orgId: ctx.orgId,
    });

    // Cache hit: only the platform fee.
    const hit =
      cap.cacheTtlS > 0
        ? await this.metrics.time('cache', 'call', () => this.cache.get(cacheKey))
        : null;
    this.metrics.cacheHits.inc({ result: hit ? 'hit' : cap.cacheTtlS > 0 ? 'miss' : 'skip' });

    let selected: Selected;
    let upstreamMs: number | null = null;
    let resv: Reservation | null = null;
    let cached = false;
    const estimate = priceCall(cap.pricing, mode, null, !!hit);
    if (estimate.total > 0n) {
      resv = await this.metrics.time('reserve', 'call', () =>
        this.budget.reserve(
          ctx,
          org,
          auth.keyLimits,
          estimate.total,
          cap.id,
          input.idempotency_key ?? null,
        ),
      );
    }

    try {
      if (hit) {
        selected = hit;
        cached = true;
      } else {
        const rl = cap.manifest.defaults.rate_limit;
        if (rl)
          await this.limiter.check([
            {
              key: `prov:${cap.providerSlug}`,
              rps: rl.rps,
              burst: Math.max(2, Math.ceil(rl.rps * 5)),
            },
          ]);
        if (!this.breaker.allow(cap.providerSlug)) {
          throw new OnemcpError(
            'UNAVAILABLE',
            `${cap.providerName} is temporarily unavailable; try later or another source.`,
            { retryAfterS: 30 },
          );
        }
        const u0 = performance.now();
        selected = await span('upstream', { provider: cap.providerSlug, capability: cap.id }, () =>
          cap.manifest.adapter === 'mcp-upstream'
            ? this.callMcp(cap, args, credential)
            : this.callUpstream(cap, args, credential, page),
        );
        upstreamMs = Math.round(performance.now() - u0);
        this.observeLatency(cap.id, upstreamMs);
        await this.cache
          .set(cacheKey, selected, cap.cacheTtlS)
          .catch((e: unknown) => this.log.warn({ err: e }, 'cache set failed'));
      }
    } catch (e) {
      if (resv)
        await this.budget
          .release(resv, 'upstream_error')
          .catch((err: unknown) => this.log.error({ err }, 'release failed'));
      const err = OnemcpError.from(e, ctx.correlationId);
      this.emitUsage(ctx, cap, 'error', err.code, started, upstreamMs, 0n, false, mode, 0);
      throw err;
    }

    const shaped = await this.metrics.time('shape', 'call', async () =>
      shape(selected, { fields: input.fields, maxTokens, cursor, page, format }),
    );

    const units = cap.pricing.per_unit
      ? countUnits(selected.data, cap.pricing.per_unit.field)
      : null;
    const price = priceCall(cap.pricing, mode, units, cached);
    if (resv) {
      await this.metrics.time('capture', 'call', () =>
        this.budget.capture(
          resv,
          {
            total: price.total,
            upstream: price.upstream,
            markup: price.markup,
            providerSlug: cap.providerSlug,
          },
          org.billingMode,
        ),
      );
    }

    const latency = Math.round(performance.now() - started);
    const out: CallOutput = {
      data: shaped.data,
      meta: {
        cost: formatCost(price.total),
        cached,
        source: cap.providerSlug,
        latency_ms: latency,
        truncated: shaped.truncated,
        next_cursor: shaped.nextCursor,
      },
      untrusted: true,
    };
    const bytes = Buffer.byteLength(JSON.stringify(out.data) ?? '');
    this.emitUsage(ctx, cap, 'ok', null, started, upstreamMs, price.total, cached, mode, bytes);
    return out;
  }

  /**
   * OMCP-603 (MVP scope): direct connection details for capabilities that allow handoff — only
   * `mcp-upstream` tools of servers without credentials (free). onemcp neither sees nor bills the data.
   * BYOK/short-lived-token handoff needs upstream token exchange and stays out of the MVP.
   */
  private handoff(ctx: RequestContext, cap: RuntimeCapability): HandoffOutput {
    if (
      cap.cap.handoff !== 'allowed' ||
      cap.manifest.adapter !== 'mcp-upstream' ||
      cap.authType !== 'none' ||
      !cap.free
    ) {
      throw new OnemcpError(
        'INVALID_ARGS',
        'Handoff is not available for this capability; use mode "proxy".',
      );
    }
    if (this.mcp.isBlocked(cap.id))
      throw new OnemcpError(
        'UNAVAILABLE',
        'Upstream tool definition changed; blocked pending review.',
      );
    this.events.emit({
      type: 'audit',
      orgId: ctx.orgId,
      actor: ctx.keyId ?? ctx.userId ?? 'unknown',
      action: 'call.handoff',
      target: cap.id,
      payload: {},
      at: new Date().toISOString(),
    });
    return {
      handoff: { url: cap.manifest.mcp!.url, token: '', expires_in_s: 0, tool: cap.cap.tool! },
      untrusted: true,
    };
  }

  private async callMcp(
    cap: RuntimeCapability,
    args: Record<string, unknown>,
    credential: Awaited<ReturnType<CredentialsService['resolve']>>,
  ): Promise<Selected> {
    const endTimer = this.metrics.upstream.startTimer({ provider: cap.providerSlug });
    try {
      const r = await this.mcp.call(cap, args, credential);
      this.breaker.success(cap.providerSlug);
      endTimer({ status: 'ok' });
      return r;
    } catch (e) {
      endTimer({ status: (e as OnemcpError).code ?? 'error' });
      if (OnemcpError.is(e) && (e.code === 'UPSTREAM_ERROR' || e.code === 'UPSTREAM_TIMEOUT'))
        this.breaker.failure(cap.providerSlug);
      throw e;
    }
  }

  private async callUpstream(
    cap: RuntimeCapability,
    args: Record<string, unknown>,
    credential: Awaited<ReturnType<CredentialsService['resolve']>>,
    page: string | number | undefined,
  ): Promise<Selected> {
    let req;
    try {
      req = buildRequest(
        cap.manifest,
        cap.cap,
        args,
        credential,
        page !== undefined ? { value: page } : undefined,
      );
    } catch (e) {
      if (e instanceof RequestBuildError) throw new OnemcpError('INVALID_ARGS', e.message);
      throw e;
    }
    const endTimer = this.metrics.upstream.startTimer({ provider: cap.providerSlug });
    try {
      const res = await this.http.request({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: req.body,
        allowHosts: cap.manifest.egress.allow_hosts,
        timeoutMs: cap.timeoutMs,
        maxBytes: this.cfg.GATEWAY_MAX_UPSTREAM_BYTES,
      });
      endTimer({ status: String(res.status) });
      this.log.debug(
        {
          provider: cap.providerSlug,
          capability: cap.id,
          url: redactUrl(cap.manifest, req.url),
          status: res.status,
          bytes: res.body.length,
          ms: Math.round(res.elapsedMs),
        },
        'upstream',
      );
      if (res.status === 429) {
        this.breaker.success(cap.providerSlug);
        const ra = Number(res.headers['retry-after']);
        throw new OnemcpError('RATE_LIMITED', `${cap.providerName} rate limit reached.`, {
          retryAfterS: Number.isFinite(ra) && ra > 0 ? Math.min(ra, 300) : 10,
        });
      }
      if (res.status >= 500) {
        this.breaker.failure(cap.providerSlug);
        throw new OnemcpError('UPSTREAM_ERROR', `Upstream returned HTTP ${res.status}.`);
      }
      this.breaker.success(cap.providerSlug);
      if (res.status >= 400) {
        throw new OnemcpError(
          'UPSTREAM_ERROR',
          `Upstream returned HTTP ${res.status}; check the arguments.`,
        );
      }
      return selectResponse(res.body, res.headers['content-type'] ?? '', cap.cap, page);
    } catch (e) {
      if (e instanceof EgressError) {
        endTimer({ status: e.code });
        if (e.code === 'TIMEOUT' || e.code === 'NETWORK') this.breaker.failure(cap.providerSlug);
        if (e.code === 'TIMEOUT')
          throw new OnemcpError('UPSTREAM_TIMEOUT', `${cap.providerName} did not answer in time.`);
        if (e.code === 'TOO_LARGE')
          throw new OnemcpError(
            'UPSTREAM_ERROR',
            'Upstream response too large; narrow the arguments.',
          );
        if (
          e.code === 'SSRF_BLOCKED' ||
          e.code === 'HOST_NOT_ALLOWED' ||
          e.code === 'SCHEME_NOT_ALLOWED'
        ) {
          this.log.warn({ provider: cap.providerSlug, code: e.code }, 'egress blocked');
          throw new OnemcpError('UPSTREAM_ERROR', 'Upstream destination blocked by egress policy.');
        }
        throw new OnemcpError('UPSTREAM_ERROR', `Could not reach ${cap.providerName}.`);
      }
      throw e;
    }
  }

  private emitUsage(
    ctx: RequestContext,
    cap: RuntimeCapability,
    status: 'ok' | 'error',
    errorCode: string | null,
    started: number,
    upstreamMs: number | null,
    cost: bigint,
    cached: boolean,
    mode: CredentialMode,
    bytes: number,
  ): void {
    const latencyMs = Math.round(performance.now() - started);
    this.metrics.stage.observe({ stage: 'total', tool: 'call' }, latencyMs / 1000);
    this.events.emit({
      type: 'usage',
      id: randomUUID(),
      orgId: ctx.orgId,
      keyId: ctx.keyId,
      capabilityId: cap.id,
      providerSlug: cap.providerSlug,
      status,
      errorCode,
      latencyMs,
      upstreamLatencyMs: upstreamMs,
      costMicros: cost.toString(),
      cached,
      credentialMode: mode,
      responseBytes: bytes,
      correlationId: ctx.correlationId,
      at: new Date().toISOString(),
    });
  }
}
