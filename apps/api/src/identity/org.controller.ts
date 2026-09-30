import { Body, Controller, Delete, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Roles, Session } from '../common/auth.guard.js';
import { parseBody } from '../common/zod.js';
import { DB } from '../infra/tokens.js';
import { InvitationsService } from './invitations.service.js';
import type { SessionClaims } from './jwt.service.js';

const UpdateOrg = z.object({ name: z.string().min(2).max(100) });
const AddMember = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  role: z.enum(['admin', 'member', 'billing']).default('member'),
});

@Controller('v1/org')
export class OrgController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(InvitationsService) private readonly invitations: InvitationsService,
  ) {}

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

  /**
   * Invites an e-mail address (OMCP-809). Nobody is added until they accept the one-time link sent by e-mail:
   * the API never returns a password or a token. Ownership cannot be granted this way.
   */
  @Post('members')
  @Roles('owner', 'admin')
  addMember(@Session() s: SessionClaims, @Body() body: unknown) {
    return this.invitations.invite(s, parseBody(AddMember, body));
  }

  @Get('invitations')
  @Roles('owner', 'admin')
  pendingInvitations(@Session() s: SessionClaims) {
    return this.invitations.list(s.orgId);
  }

  @Delete('invitations/:id')
  @Roles('owner', 'admin')
  async revokeInvitation(@Session() s: SessionClaims, @Param('id') id: string) {
    await this.invitations.revoke(s, id);
    return { revoked: true };
  }
}
