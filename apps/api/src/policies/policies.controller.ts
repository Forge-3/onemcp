import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { CHANNELS, Money } from '@onemcp/shared';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { parseBody } from '../common/zod.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { BusService } from '../infra/bus.service.js';
import { DB } from '../infra/tokens.js';

const pattern = z.string().regex(/^[a-z0-9_.*]{1,128}$/, 'capability glob, e.g. "etherscan.*"');
const usd = z
  .string()
  .regex(/^\d+(\.\d{1,6})?$/)
  .transform((v) => Money.fromUsd(v))
  .nullable();

const UpdatePolicy = z.object({
  allow: z.array(pattern).max(200).default([]),
  deny: z.array(pattern).max(200).default([]),
  dailyLimitUsd: usd.optional(),
  monthlyLimitUsd: usd.optional(),
  lowBalanceAlertUsd: usd.optional(),
  alertEmail: z.email().nullable().optional(),
});

const fmt = (v: bigint | null | undefined) =>
  v === null || v === undefined ? null : Money.toUsdString(v);

/** Org policies: allow/deny capability globs (deny wins), spend limits, low-balance alert. */
@Controller('v1/policies')
export class PoliciesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  @Get()
  async get(@Session() s: SessionClaims) {
    const p = await withOrg(this.db, s.orgId, (tx) =>
      tx.policy.findUnique({ where: { orgId: s.orgId } }),
    );
    return {
      allow: p?.allow ?? [],
      deny: p?.deny ?? [],
      dailyLimit: fmt(p?.dailyLimitMicros),
      monthlyLimit: fmt(p?.monthlyLimitMicros),
      lowBalanceAlert: fmt(p?.lowBalanceAlertMicros),
      alertEmail: p?.alertEmail ?? null,
    };
  }

  @Put()
  @Roles('owner', 'admin')
  async update(@Session() s: SessionClaims, @Body() body: unknown) {
    const b = parseBody(UpdatePolicy, body);
    const data = {
      allow: b.allow,
      deny: b.deny,
      ...(b.dailyLimitUsd !== undefined ? { dailyLimitMicros: b.dailyLimitUsd } : {}),
      ...(b.monthlyLimitUsd !== undefined ? { monthlyLimitMicros: b.monthlyLimitUsd } : {}),
      ...(b.lowBalanceAlertUsd !== undefined
        ? { lowBalanceAlertMicros: b.lowBalanceAlertUsd }
        : {}),
      ...(b.alertEmail !== undefined ? { alertEmail: b.alertEmail } : {}),
    };
    await withSystem(this.db, 'policy update + audit', async (tx) => {
      await tx.policy.upsert({
        where: { orgId: s.orgId },
        update: data,
        create: { orgId: s.orgId, ...data },
      });
      await auditAction(tx, s, 'policy.updated', s.orgId, { allow: b.allow, deny: b.deny });
    });
    await this.bus.publish(CHANNELS.policiesChanged, { orgId: s.orgId });
    return this.get(s);
  }
}
