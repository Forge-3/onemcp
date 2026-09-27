import { Body, Controller, Delete, Get, Inject, Param, Post } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { CHANNELS, generateApiKey, hashApiKeySecret, Money, SCOPES } from '@onemcp/shared';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { BusService } from '../infra/bus.service.js';
import { DB } from '../infra/tokens.js';
import type { SessionClaims } from './jwt.service.js';

const usd = z
  .string()
  .regex(/^\d+(\.\d{1,6})?$/, 'USD amount like "5" or "0.25"')
  .transform((v) => Money.fromUsd(v));

const scope = z
  .string()
  .refine(
    (s) => s === '*' || (SCOPES as readonly string[]).includes(s) || /^call:[a-z0-9_.*]+$/.test(s),
    'unknown scope',
  );

export const CreateKey = z.object({
  name: z.string().min(1).max(100),
  env: z.enum(['live', 'test']).default('live'),
  scopes: z.array(scope).min(1).max(50).default(['*']),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
  dailyLimitUsd: usd.optional(),
  monthlyLimitUsd: usd.optional(),
});

function view(k: {
  id: string;
  name: string;
  env: string;
  prefix: string;
  scopes: string[];
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  dailyLimitMicros: bigint | null;
  monthlyLimitMicros: bigint | null;
}) {
  return {
    id: k.id,
    name: k.name,
    env: k.env,
    prefix: `omcp_${k.env}_${k.prefix}_…`,
    scopes: k.scopes,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    revokedAt: k.revokedAt,
    lastUsedAt: k.lastUsedAt,
    dailyLimit: k.dailyLimitMicros === null ? null : Money.toUsdString(k.dailyLimitMicros),
    monthlyLimit: k.monthlyLimitMicros === null ? null : Money.toUsdString(k.monthlyLimitMicros),
  };
}

/** API keys: `omcp_<env>_<prefix>_<secret>`, stored as HMAC(pepper) + prefix; the full key is shown once. */
@Controller('v1/api-keys')
export class ApiKeysController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  @Get()
  async list(@Session() s: SessionClaims) {
    const keys = await withOrg(this.db, s.orgId, (tx) =>
      tx.apiKey.findMany({ where: { orgId: s.orgId }, orderBy: { createdAt: 'desc' } }),
    );
    return keys.map(view);
  }

  @Post()
  @Roles('owner', 'admin', 'member')
  async create(@Session() s: SessionClaims, @Body() body: unknown) {
    const b = parseBody(CreateKey, body);
    const { key, prefix, secret } = generateApiKey(b.env);
    const row = await withSystem(this.db, 'api key create + audit', async (tx) => {
      const k = await tx.apiKey.create({
        data: {
          orgId: s.orgId,
          name: b.name,
          env: b.env,
          prefix,
          hash: hashApiKeySecret(this.cfg.API_KEY_PEPPER, secret),
          scopes: b.scopes,
          createdByUserId: s.userId,
          expiresAt: b.expiresInDays ? new Date(Date.now() + b.expiresInDays * 86_400_000) : null,
          dailyLimitMicros: b.dailyLimitUsd ?? null,
          monthlyLimitMicros: b.monthlyLimitUsd ?? null,
        },
      });
      await auditAction(tx, s, 'api_key.created', k.id, { name: b.name, scopes: b.scopes });
      return k;
    });
    return { ...view(row), key, notice: 'Store this key now; it will not be shown again.' };
  }

  @Post(':id/rotate')
  @Roles('owner', 'admin', 'member')
  async rotate(@Session() s: SessionClaims, @Param('id') id: string) {
    const { key, prefix, secret } = generateApiKey();
    const res = await withSystem(this.db, 'api key rotate + audit', async (tx) => {
      const old = await tx.apiKey.findFirst({ where: { id, orgId: s.orgId, revokedAt: null } });
      if (!old) throw new ApiError('NOT_FOUND', 'Key not found.');
      await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
      const k = await tx.apiKey.create({
        data: {
          orgId: s.orgId,
          name: old.name,
          env: old.env,
          prefix,
          hash: hashApiKeySecret(this.cfg.API_KEY_PEPPER, secret),
          scopes: old.scopes,
          createdByUserId: s.userId,
          rotatedFromId: old.id,
          expiresAt: old.expiresAt,
          dailyLimitMicros: old.dailyLimitMicros,
          monthlyLimitMicros: old.monthlyLimitMicros,
        },
      });
      await auditAction(tx, s, 'api_key.rotated', k.id, { from: old.id });
      return { k, oldPrefix: old.prefix };
    });
    await this.bus.publish(CHANNELS.apiKeysChanged, { prefix: res.oldPrefix });
    const fullKey = key.replace(/^omcp_live_/, `omcp_${res.k.env}_`);
    return {
      ...view(res.k),
      key: fullKey,
      notice: 'Store this key now; it will not be shown again.',
    };
  }

  @Delete(':id')
  @Roles('owner', 'admin', 'member')
  async revoke(@Session() s: SessionClaims, @Param('id') id: string) {
    const prefix = await withSystem(this.db, 'api key revoke + audit', async (tx) => {
      const k = await tx.apiKey.findFirst({ where: { id, orgId: s.orgId } });
      if (!k) throw new ApiError('NOT_FOUND', 'Key not found.');
      if (!k.revokedAt) await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
      await auditAction(tx, s, 'api_key.revoked', id);
      return k.prefix;
    });
    await this.bus.publish(CHANNELS.apiKeysChanged, { prefix });
    return { ok: true };
  }
}
