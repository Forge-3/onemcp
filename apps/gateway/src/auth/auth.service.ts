import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { withSystem, type Db } from '@onemcp/db';
import {
  CHANNELS,
  hashApiKeySecret,
  OnemcpError,
  parseApiKey,
  safeEqualHex,
  STREAMS,
  type RequestContext,
} from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { LRUCache } from 'lru-cache';
import type { Logger } from 'pino';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { BusService } from '../infra/bus.service.js';
import { DB, LOGGER, REDIS } from '../infra/tokens.js';

interface CachedKey {
  id: string;
  orgId: string;
  hash: string;
  scopes: string[];
  expiresAt: number | null;
  revoked: boolean;
  dailyLimitMicros: bigint | null;
  monthlyLimitMicros: bigint | null;
}

export interface AuthResult {
  ctx: RequestContext;
  keyLimits: { daily: bigint | null; monthly: bigint | null };
}

const MISSING = Symbol('missing');

/**
 * Bearer auth for the data plane: API keys (HMAC lookup by prefix, in-memory LRU with pub/sub
 * invalidation, lastUsedAt async) or OAuth 2.1 access tokens (JWT via JWKS of the api).
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private readonly keys = new LRUCache<string, CachedKey | typeof MISSING>({
    max: 50_000,
    ttl: 60_000,
  });
  private readonly lastUsedFlush = new Map<string, number>();
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private devOrgId: string | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe(CHANNELS.apiKeysChanged, (msg) => {
      try {
        const { prefix } = JSON.parse(msg) as { prefix?: string };
        if (prefix) this.keys.delete(prefix);
        else this.keys.clear();
      } catch {
        this.keys.clear();
      }
    });
    this.jwks = createRemoteJWKSet(new URL('/oauth/jwks', this.cfg.API_INTERNAL_URL), {
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
  }

  get resourceMetadataUrl(): string {
    return new URL('/.well-known/oauth-protected-resource', this.cfg.GATEWAY_PUBLIC_URL).toString();
  }

  get resource(): string {
    return new URL('/mcp', this.cfg.GATEWAY_PUBLIC_URL).toString();
  }

  async authenticate(
    authorization: string | undefined,
    correlationId: string,
  ): Promise<AuthResult> {
    const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
    if (!m) throw new OnemcpError('UNAUTHENTICATED', 'Missing bearer token.');
    const token = m[1]!;
    if (token.startsWith('omcp_')) return this.fromApiKey(token, correlationId);
    if (token.split('.').length === 3) return this.fromJwt(token, correlationId);
    if (
      this.cfg.NODE_ENV !== 'production' &&
      this.cfg.GATEWAY_DEV_API_KEY &&
      token === this.cfg.GATEWAY_DEV_API_KEY
    ) {
      return this.fromDevKey(correlationId);
    }
    throw new OnemcpError('UNAUTHENTICATED', 'Invalid token.');
  }

  private async lookupKey(prefix: string): Promise<CachedKey | null> {
    const hit = this.keys.get(prefix);
    if (hit === MISSING) return null;
    if (hit) return hit;
    // Pre-auth lookup: the org is not known yet, so this is a system query by unique prefix.
    const row = await withSystem(this.db, 'gateway api-key lookup by prefix', (tx) =>
      tx.apiKey.findUnique({ where: { prefix } }),
    );
    if (!row) {
      this.keys.set(prefix, MISSING, { ttl: 10_000 });
      return null;
    }
    const k: CachedKey = {
      id: row.id,
      orgId: row.orgId,
      hash: row.hash,
      scopes: row.scopes,
      expiresAt: row.expiresAt?.getTime() ?? null,
      revoked: !!row.revokedAt,
      dailyLimitMicros: row.dailyLimitMicros,
      monthlyLimitMicros: row.monthlyLimitMicros,
    };
    this.keys.set(prefix, k);
    return k;
  }

  private async fromApiKey(token: string, correlationId: string): Promise<AuthResult> {
    const parsed = parseApiKey(token);
    if (!parsed) throw new OnemcpError('UNAUTHENTICATED', 'Invalid API key.');
    const k = await this.lookupKey(parsed.prefix);
    if (!k || !safeEqualHex(k.hash, hashApiKeySecret(this.cfg.API_KEY_PEPPER, parsed.secret))) {
      throw new OnemcpError('UNAUTHENTICATED', 'Invalid API key.');
    }
    if (k.revoked) throw new OnemcpError('UNAUTHENTICATED', 'API key revoked.');
    if (k.expiresAt !== null && k.expiresAt < Date.now())
      throw new OnemcpError('UNAUTHENTICATED', 'API key expired.');
    this.touch(k.id, k.orgId);
    return {
      ctx: {
        orgId: k.orgId,
        keyId: k.id,
        userId: null,
        scopes: k.scopes,
        authKind: 'api_key',
        correlationId,
      },
      keyLimits: { daily: k.dailyLimitMicros, monthly: k.monthlyLimitMicros },
    };
  }

  /** lastUsedAt is written by the api worker from the events stream, at most once a minute per key. */
  private touch(keyId: string, orgId: string): void {
    const now = Date.now();
    if ((this.lastUsedFlush.get(keyId) ?? 0) > now - 60_000) return;
    this.lastUsedFlush.set(keyId, now);
    if (this.lastUsedFlush.size > 100_000) this.lastUsedFlush.clear();
    const event = JSON.stringify({
      type: 'key_used',
      keyId,
      orgId,
      at: new Date(now).toISOString(),
    });
    this.redis
      .xadd(STREAMS.events, 'MAXLEN', '~', '1000000', '*', 'event', event)
      .catch((e: unknown) => this.log.warn({ err: e }, 'key_used publish failed'));
  }

  private async fromJwt(token: string, correlationId: string): Promise<AuthResult> {
    try {
      const { payload } = await jwtVerify(token, this.jwks!, {
        issuer: this.cfg.AUTH_ISSUER ?? this.cfg.API_PUBLIC_URL,
        audience: this.resource,
        algorithms: ['EdDSA'],
        clockTolerance: 5,
      });
      const orgId = payload.org_id;
      if (typeof orgId !== 'string' || typeof payload.sub !== 'string')
        throw new Error('missing claims');
      const scopes =
        typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : [];
      return {
        ctx: { orgId, keyId: null, userId: payload.sub, scopes, authKind: 'oauth', correlationId },
        keyLimits: { daily: null, monthly: null },
      };
    } catch (e) {
      this.log.debug({ err: (e as Error).message }, 'jwt rejected');
      throw new OnemcpError('UNAUTHENTICATED', 'Invalid or expired access token.');
    }
  }

  private async fromDevKey(correlationId: string): Promise<AuthResult> {
    if (!this.devOrgId) {
      const org = await withSystem(this.db, 'gateway dev key org', (tx) =>
        tx.org.findUnique({ where: { slug: this.cfg.GATEWAY_DEV_ORG_SLUG } }),
      );
      if (!org) throw new OnemcpError('UNAUTHENTICATED', 'Dev org not found.');
      this.devOrgId = org.id;
    }
    return {
      ctx: {
        orgId: this.devOrgId,
        keyId: null,
        userId: null,
        scopes: ['*'],
        authKind: 'dev',
        correlationId,
      },
      keyLimits: { daily: null, monthly: null },
    };
  }
}
