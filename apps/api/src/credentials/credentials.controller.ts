import { Body, Controller, Delete, Get, Inject, Param, Post } from '@nestjs/common';
import { encryptedSecretToDb, withOrg, withSystem, type Db } from '@onemcp/db';
import { CHANNELS, encryptSecret, type KmsProvider } from '@onemcp/shared';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { BusService } from '../infra/bus.service.js';
import { DB, KMS } from '../infra/tokens.js';

const CreateCredential = z.object({
  name: z
    .string()
    .regex(
      /^[a-z][a-z0-9_]{1,40}$/,
      'credential name from the connector manifest (auth.credential)',
    ),
  secret: z
    .string()
    .min(4)
    .max(4096)
    .refine((s) => !/[\r\n\0]/.test(s), 'no line breaks'),
  label: z.string().max(100).optional(),
});

/** BYOK credentials: envelope-encrypted (DEK per secret, KEK in KMS). Only last4 is ever returned. */
@Controller('v1/credentials')
export class CredentialsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KMS) private readonly kms: KmsProvider | null,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  @Get()
  async list(@Session() s: SessionClaims) {
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.credential.findMany({
        where: { orgId: s.orgId, revokedAt: null },
        select: {
          id: true,
          name: true,
          label: true,
          last4: true,
          createdAt: true,
          lastUsedAt: true,
          kmsProvider: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return rows.map((r) => ({ ...r, last4: r.last4 ? `…${r.last4}` : null }));
  }

  @Post()
  @Roles('owner', 'admin')
  async create(@Session() s: SessionClaims, @Body() body: unknown) {
    if (!this.kms)
      throw new ApiError('NOT_CONFIGURED', 'Credential encryption (KMS) is not configured.');
    const b = parseBody(CreateCredential, body);
    const enc = await encryptSecret(this.kms, b.secret);
    const row = await withSystem(this.db, 'byok credential create + audit', async (tx) => {
      // One active credential per name: revoke the previous one.
      await tx.credential.updateMany({
        where: { orgId: s.orgId, name: b.name, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const c = await tx.credential.create({
        data: {
          orgId: s.orgId,
          name: b.name,
          mode: 'byok',
          label: b.label ?? null,
          last4: b.secret.slice(-4),
          ...encryptedSecretToDb(enc),
        },
      });
      await auditAction(tx, s, 'credential.created', c.id, { name: b.name });
      return c;
    });
    await this.bus.publish(CHANNELS.credentialsChanged, { orgId: s.orgId });
    return {
      id: row.id,
      name: row.name,
      label: row.label,
      last4: `…${row.last4}`,
      createdAt: row.createdAt,
    };
  }

  @Delete(':id')
  @Roles('owner', 'admin')
  async revoke(@Session() s: SessionClaims, @Param('id') id: string) {
    await withSystem(this.db, 'byok credential revoke + audit', async (tx) => {
      const n = await tx.credential.updateMany({
        where: { id, orgId: s.orgId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (n.count === 0) throw new ApiError('NOT_FOUND', 'Credential not found.');
      await auditAction(tx, s, 'credential.revoked', id);
    });
    await this.bus.publish(CHANNELS.credentialsChanged, { orgId: s.orgId });
    return { ok: true };
  }
}
