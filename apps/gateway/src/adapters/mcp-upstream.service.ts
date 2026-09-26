import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  connectMcp,
  listAllTools,
  safeFetch,
  toolDefinitionHash,
  type CredentialSecret,
  type SafeHttpClient,
} from '@onemcp/connector-sdk';
import { OnemcpError } from '@onemcp/shared';
import type { Logger } from 'pino';
import { CatalogService, type RuntimeCapability } from '../catalog/catalog.service.js';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { EventsService } from '../events/events.service.js';
import { SAFE_HTTP } from '../egress/tokens.js';
import { LOGGER } from '../infra/tokens.js';
import type { Selected } from '../execution/response-shaper.js';
import { CircuitBreaker } from '../execution/circuit-breaker.js';

interface Conn {
  client: Client;
  key: string;
}

/**
 * Adapter `mcp-upstream` (OMCP-601/602/604): calls tools of external MCP servers through SafeHttpClient,
 * and pins every tool definition to the hash approved in review. A periodic health check re-reads
 * tools/list; a changed/missing definition blocks the capability immediately and reports it (the api
 * unpublishes the connector until a human re-approves).
 */
@Injectable()
export class McpUpstreamService implements OnModuleInit, OnModuleDestroy {
  private readonly conns = new Map<string, Conn>();
  private readonly blocked = new Map<string, string>(); // capabilityId → reason
  private readonly verified = new Set<string>(); // `${manifestHash}` checked at least once
  private timer: NodeJS.Timeout | null = null;
  breaker: CircuitBreaker | null = null;

  constructor(
    @Inject(SAFE_HTTP) private readonly http: SafeHttpClient,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  onModuleInit(): void {
    if (this.cfg.NODE_ENV === 'test') return;
    this.timer = setInterval(
      () =>
        void this.healthCheck().catch((e: unknown) =>
          this.log.warn({ err: e }, 'mcp health check failed'),
        ),
      60_000,
    );
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled([...this.conns.values()].map((c) => c.client.close()));
  }

  isBlocked(capabilityId: string): boolean {
    return this.blocked.has(capabilityId);
  }

  private async conn(cap: RuntimeCapability, credential: CredentialSecret | null): Promise<Conn> {
    const m = cap.manifest;
    const key = `${cap.manifestHash}:${credential?.mode ?? 'none'}:${credential ? credential.secret.slice(-6) : ''}`;
    const existing = this.conns.get(key);
    if (existing) return existing;
    const headers: Record<string, string> = {};
    if (credential && m.auth.type === 'bearer')
      headers.authorization = `Bearer ${credential.secret}`;
    if (credential && m.auth.type === 'header' && m.auth.name)
      headers[m.auth.name] = `${m.auth.prefix ?? ''}${credential.secret}`;
    const client = await connectMcp(m.mcp!.url, {
      fetch: safeFetch(this.http, {
        allowHosts: m.egress.allow_hosts,
        timeoutMs: cap.timeoutMs,
        maxBytes: this.cfg.GATEWAY_MAX_UPSTREAM_BYTES,
      }),
      headers,
      name: 'onemcp-gateway',
    });
    const conn = { client, key };
    this.conns.set(key, conn);
    return conn;
  }

  private drop(key: string): void {
    const c = this.conns.get(key);
    this.conns.delete(key);
    void c?.client.close().catch(() => undefined);
  }

  /** Compare upstream definitions with the pinned hashes of one connector version. */
  async verify(caps: RuntimeCapability[], client: Client): Promise<void> {
    const tools = await listAllTools(client);
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const cap of caps) {
      const tool = cap.cap.tool!;
      const pinned = cap.manifest.mcp?.tool_hashes[tool];
      const actual = byName.get(tool);
      const actualHash = actual ? toolDefinitionHash(actual) : null;
      if (actualHash === pinned) {
        this.blocked.delete(cap.id);
        continue;
      }
      if (this.blocked.has(cap.id)) continue;
      const reason = actual ? 'definition changed' : 'tool removed';
      this.blocked.set(cap.id, reason);
      this.log.warn(
        { capability: cap.id, reason },
        'ALERT upstream MCP tool definition does not match pinned hash — blocked',
      );
      const at = new Date().toISOString();
      this.events.emit({
        type: 'audit',
        orgId: null,
        actor: 'gateway',
        action: 'mcp.tool_definition_changed',
        target: cap.id,
        payload: {
          connector: cap.providerSlug,
          tool,
          reason,
          pinned: pinned ?? null,
          actual: actualHash,
        },
        at,
      });
      this.events.emitRaw({
        type: 'mcp_tool_changed',
        connector: cap.providerSlug,
        capabilityId: cap.id,
        tool,
        reason,
        manifestHash: cap.manifestHash,
        at,
      });
    }
    this.verified.add(caps[0]!.manifestHash);
  }

  /** Periodic probe of all mcp-upstream connectors (tools/list), feeding breaker + pinning. */
  async healthCheck(): Promise<void> {
    const groups = new Map<string, RuntimeCapability[]>();
    for (const c of this.catalog.searchIndex().all()) {
      if (c.manifest.adapter !== 'mcp-upstream' || c.authType !== 'none') continue;
      const list = groups.get(c.manifestHash) ?? [];
      list.push(c);
      groups.set(c.manifestHash, list);
    }
    for (const caps of groups.values()) {
      try {
        const conn = await this.conn(caps[0]!, null);
        await this.verify(caps, conn.client);
        this.breaker?.success(caps[0]!.providerSlug);
      } catch (e) {
        this.breaker?.failure(caps[0]!.providerSlug);
        this.log.warn(
          { connector: caps[0]!.providerSlug, err: (e as Error).message },
          'mcp upstream health check failed',
        );
      }
    }
  }

  async call(
    cap: RuntimeCapability,
    args: Record<string, unknown>,
    credential: CredentialSecret | null,
  ): Promise<Selected> {
    if (this.blocked.has(cap.id)) {
      throw new OnemcpError(
        'UNAVAILABLE',
        `Upstream tool definition changed (${this.blocked.get(cap.id)}); blocked pending review.`,
      );
    }
    let conn: Conn;
    try {
      conn = await this.conn(cap, credential);
    } catch {
      throw new OnemcpError('UPSTREAM_ERROR', `Could not connect to ${cap.providerName}.`);
    }
    if (!this.verified.has(cap.manifestHash)) {
      const siblings = this.catalog
        .searchIndex()
        .all()
        .filter((c) => c.manifestHash === cap.manifestHash);
      try {
        await this.verify(siblings, conn.client);
      } catch {
        this.drop(conn.key);
        throw new OnemcpError('UPSTREAM_ERROR', `Could not verify tools of ${cap.providerName}.`);
      }
      if (this.blocked.has(cap.id))
        throw new OnemcpError(
          'UNAVAILABLE',
          `Upstream tool definition changed (${this.blocked.get(cap.id)}); blocked pending review.`,
        );
    }
    let res: {
      isError?: boolean;
      content?: { type: string; text?: string }[];
      structuredContent?: unknown;
    };
    try {
      res = (await conn.client.callTool({ name: cap.cap.tool!, arguments: args }, undefined, {
        timeout: cap.timeoutMs,
      })) as typeof res;
    } catch (e) {
      this.drop(conn.key);
      const msg = (e as Error).message ?? '';
      if (/timed? ?out/i.test(msg))
        throw new OnemcpError('UPSTREAM_TIMEOUT', `${cap.providerName} did not answer in time.`);
      throw new OnemcpError('UPSTREAM_ERROR', `${cap.providerName} MCP call failed.`);
    }
    if (res.isError)
      throw new OnemcpError(
        'UPSTREAM_ERROR',
        `${cap.providerName} tool returned an error; check the arguments.`,
      );
    let data: unknown = res.structuredContent;
    if (data === undefined) {
      const text = (res.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { data, nextUpstream: null };
  }
}
