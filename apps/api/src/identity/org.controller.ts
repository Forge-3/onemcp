import { randomBytes } from 'node:crypto';
import { Body, Controller, Get, Inject, Patch, Post } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import { DB } from '../infra/tokens.js';
import type { SessionClaims } from './jwt.service.js';

const UpdateOrg = z.object({ name: z.string().min(2).max(100) });
const AddMember = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  role: z.enum(['admin', 'member', 'billing']).default('member'),
});

@Controller('v1/org')
export class OrgController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  async get(@Session() s: SessionClaims) {
    const org = await withOrg(this.db, s.orgId, (tx) =>
      tx.org.findUniqueOrThrow({ where: { id: s.orgId } }),
    );
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      billingMode: org.billingMode,
      creditLimitMicros: org.creditLimitMicros.toString(),
      status: org.status,
      region: org.region,
      role: s.role,
    };
  }

  @Patch()
  @Roles('owner', 'admin')
  async update(@Session() s: SessionClaims, @Body() body: unknown) {
    const b = parseBody(UpdateOrg, body);
    await withSystem(this.db, 'org update + audit', async (tx) => {
      await tx.org.update({ where: { id: s.orgId }, data: { name: b.name } });
      await auditAction(tx, s, 'org.updated', s.orgId, b);
    });
    return this.get(s);
  }

  @Get('members')
  async members(@Session() s: SessionClaims) {
    const rows = await withOrg(this.db, s.orgId, (tx) =>
      tx.membership.findMany({
        where: { orgId: s.orgId },
        include: { user: { select: { email: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return rows.map((m) => ({
      id: m.id,
      email: m.user.email,
      name: m.user.name,
      role: m.role,
      since: m.createdAt,
    }));
  }

  /** Adds a member; an unknown email gets an account with a one-time temporary password (dev/demo flow). */
  @Post('members')
  @Roles('owner', 'admin')
  async addMember(@Session() s: SessionClaims, @Body() body: unknown) {
    const b = parseBody(AddMember, body);
    let tempPassword: string | null = null;
    await withSystem(this.db, 'org add member (cross-tenant user lookup)', async (tx) => {
      let user = await tx.user.findUnique({ where: { email: b.email } });
      if (!user) {
        tempPassword = randomBytes(9).toString('base64url');
        user = await tx.user.create({
          data: { email: b.email, passwordHash: await hashPassword(tempPassword) },
        });
      }
      if (
        await tx.membership.findUnique({
          where: { orgId_userId: { orgId: s.orgId, userId: user.id } },
        })
      ) {
        throw new ApiError('CONFLICT', 'Already a member.');
      }
      await tx.membership.create({ data: { orgId: s.orgId, userId: user.id, role: b.role } });
      await auditAction(tx, s, 'org.member_added', user.id, { role: b.role });
    });
    return { email: b.email, role: b.role, ...(tempPassword ? { tempPassword } : {}) };
  }
}
