import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { auditAction } from '../audit/audit.js';
import { ApiError } from '../common/http-error.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { DB, LOGGER, REDIS } from '../infra/tokens.js';
import { MailerService } from '../mail/mailer.service.js';
import type { Role, SessionClaims } from './jwt.service.js';

export const INVITATION_TTL_MS = 7 * 86_400_000;
const TOKEN_PREFIX = 'omcp_inv_';

/** One answer for every way a link can be wrong (unknown, used, revoked, expired): no oracle for guessers. */
const invalid = () =>
  new ApiError('BAD_REQUEST', 'This invitation link is invalid or has expired.');

/**
 * Invitations by e-mail (OMCP-809), replacing the temporary password the API used to return.
 * The token is 256 random bits, travels only by e-mail and is stored as an HMAC (a database leak does not
 * yield usable links). It is single use, expires after 7 days and can never grant ownership.
 */
@Injectable()
export class InvitationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  hashToken(token: string): string {
    return createHmac('sha256', this.cfg.API_KEY_PEPPER).update(token).digest('hex');
  }

  private async throttle(key: string, max: number, ttlS: number): Promise<void> {
    const k = `omcp:api:throttle:${key}`;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, ttlS);
    if (n > max) throw new ApiError('RATE_LIMITED', 'Too many requests; try again later.');
  }

  async invite(s: SessionClaims, input: { email: string; role: Exclude<Role, 'owner'> }) {
    await this.throttle(`invite:${s.orgId}`, this.cfg.INVITE_MAX_PER_HOUR, 3600);
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const { orgName, inviter } = await withSystem(
      this.db,
      'org invite (cross-tenant user lookup)',
      async (tx) => {
        const org = await tx.org.findUniqueOrThrow({ where: { id: s.orgId } });
        const user = await tx.user.findUnique({ where: { email: input.email } });
        if (
          user &&
          (await tx.membership.findUnique({
            where: { orgId_userId: { orgId: s.orgId, userId: user.id } },
          }))
        )
          throw new ApiError('CONFLICT', 'Already a member.');
        // Re-inviting replaces the previous link: only the newest one works.
        await tx.invitation.updateMany({
          where: { orgId: s.orgId, email: input.email, acceptedAt: null, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.invitation.create({
          data: {
            orgId: s.orgId,
            email: input.email,
            role: input.role,
            tokenHash: this.hashToken(token),
            invitedBy: s.userId,
            expiresAt,
          },
        });
        await auditAction(tx, s, 'org.member_invited', input.email, { role: input.role });
        return { orgName: org.name, inviter: s.email };
      },
    );

    const link = `${this.cfg.WEB_PUBLIC_URL.replace(/\/$/, '')}/accept-invite?token=${encodeURIComponent(token)}`;
    let emailSent = true;
    try {
      await this.mailer.send({
        to: input.email,
        subject: `Zaproszenie do organizacji ${orgName} w onemcp`,
        text:
          `${inviter} zaprasza Cię do organizacji "${orgName}" w onemcp (rola: ${input.role}).\n\n` +
          `Aby przyjąć zaproszenie, otwórz jednorazowy link (ważny 7 dni):\n${link}\n\n` +
          `Jeśli to nie Ty go oczekiwałeś, zignoruj tę wiadomość.\n\n---\n` +
          `${inviter} invited you to "${orgName}" on onemcp (role: ${input.role}). ` +
          `Open the one-time link above within 7 days to accept; ignore this message if unexpected.`,
      });
    } catch (e) {
      emailSent = false;
      // Never the message body or the link: only that sending failed.
      this.log.error({ err: (e as Error).message, orgId: s.orgId }, 'invitation e-mail failed');
    }
    return {
      email: input.email,
      role: input.role,
      status: 'invited' as const,
      expiresAt,
      emailSent,
    };
  }

  async list(orgId: string) {
    const rows = await withOrg(this.db, orgId, (tx) =>
      tx.invitation.findMany({
        where: { orgId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      invitedBy: r.invitedBy,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
    }));
  }

  async revoke(s: SessionClaims, id: string): Promise<void> {
    await withSystem(this.db, 'org invitation revoke', async (tx) => {
      const r = await tx.invitation.updateMany({
        where: { id, orgId: s.orgId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (r.count !== 1) throw new ApiError('NOT_FOUND', 'Invitation not found.');
      await auditAction(tx, s, 'org.invitation_revoked', id, {});
    });
  }

  /** What the accept page needs to show; the caller holds the token, so it may learn the org and the address. */
  async preview(token: string, ip: string) {
    await this.throttle(`invite-accept:${ip}`, this.cfg.INVITE_ACCEPT_MAX_PER_5MIN, 300);
    return withSystem(this.db, 'invitation preview', async (tx) => {
      const inv = await this.find(tx, token);
      const user = await tx.user.findUnique({ where: { email: inv.email } });
      return {
        orgName: inv.org.name,
        email: inv.email,
        role: inv.role,
        needsPassword: !user,
        expiresAt: inv.expiresAt,
      };
    });
  }

  /**
   * Accepts an invitation. The token proves control of the mailbox, so it is enough to join with an existing
   * account (no password needed, and none is read); a new account needs a password. Consuming the token is
   * one conditional UPDATE, so two parallel requests cannot both succeed.
   */
  async accept(
    token: string,
    input: { password?: string | undefined; name?: string | undefined },
    ip: string,
  ) {
    await this.throttle(`invite-accept:${ip}`, this.cfg.INVITE_ACCEPT_MAX_PER_5MIN, 300);
    const passwordHash = input.password ? await hashPassword(input.password) : null;
    return withSystem(this.db, 'invitation accept', async (tx) => {
      const inv = await this.find(tx, token);
      let user = await tx.user.findUnique({ where: { email: inv.email } });
      const created = !user;
      if (!user) {
        if (!passwordHash)
          throw new ApiError('BAD_REQUEST', 'A password is required to create the account.');
        user = await tx.user.create({
          data: { email: inv.email, name: input.name ?? null, passwordHash },
        });
      }
      const consumed = await tx.invitation.updateMany({
        where: { id: inv.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (consumed.count !== 1) throw invalid();
      const has = await tx.membership.findUnique({
        where: { orgId_userId: { orgId: inv.orgId, userId: user.id } },
      });
      if (!has)
        await tx.membership.create({ data: { orgId: inv.orgId, userId: user.id, role: inv.role } });
      await auditAction(
        tx,
        {
          userId: user.id,
          orgId: inv.orgId,
          role: inv.role as Role,
          admin: false,
          email: inv.email,
        },
        'org.member_joined',
        user.id,
        { role: inv.role, invitation: inv.id, accountCreated: created },
      );
      return { status: created ? ('created' as const) : ('joined' as const), email: inv.email };
    });
  }

  private async find(tx: Parameters<Parameters<typeof withSystem>[2]>[0], token: string) {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) throw invalid();
    const inv = await tx.invitation.findUnique({
      where: { tokenHash: this.hashToken(token) },
      include: { org: true },
    });
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt <= new Date()) throw invalid();
    return inv;
  }
}
