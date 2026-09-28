import { randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { withSystem, type Db } from '@onemcp/db';
import { hashPassword, verifyPassword } from '@onemcp/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { auditAction } from '../audit/audit.js';
import { Public, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { DB, REDIS } from '../infra/tokens.js';
import { JwtService, type Role, type SessionClaims } from './jwt.service.js';
import {
  clearedSessionCookie,
  CLIENT_HEADER,
  readCookie,
  revokedSessionKey,
  sessionCookie,
  sessionCookieName,
} from './session-cookie.js';

const Signup = z.object({
  email: z
    .email()
    .max(200)
    .transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(200),
  name: z.string().max(100).optional(),
  orgName: z.string().min(2).max(100),
});
const Login = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(200),
  orgId: z.string().optional(),
});
const SwitchOrg = z.object({ orgId: z.string().min(1) });

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30);
  return `${base || 'org'}-${randomBytes(3).toString('hex')}`;
}

@Controller('v1')
export class AuthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
  ) {}

  private async throttle(key: string, max: number): Promise<void> {
    const k = `omcp:api:throttle:${key}`;
    const n = await this.redis.incr(k);
    if (n === 1) await this.redis.expire(k, 300);
    if (n > max)
      throw new ApiError('RATE_LIMITED', 'Too many attempts; try again in a few minutes.');
  }

  private async issue(userId: string, email: string, admin: boolean, orgId?: string) {
    const memberships = await withSystem(
      this.db,
      'auth: memberships of the signing-in user',
      (tx) =>
        tx.membership.findMany({
          where: { userId },
          include: { org: true },
          orderBy: { createdAt: 'asc' },
        }),
    );
    const m = orgId ? memberships.find((x) => x.orgId === orgId) : memberships[0];
    if (!m) throw new ApiError('FORBIDDEN', 'No organization membership.');
    const claims: SessionClaims = { userId, orgId: m.orgId, role: m.role as Role, admin, email };
    return {
      token: await this.jwt.signSession(claims),
      user: { id: userId, email, isPlatformAdmin: admin },
      org: { id: m.org.id, name: m.org.name, slug: m.org.slug, role: m.role },
      orgs: memberships.map((x) => ({ id: x.org.id, name: x.org.name, role: x.role })),
    };
  }

  /**
   * Sets the httpOnly session cookie. The dashboard (CLIENT_HEADER=web) never receives the token in
   * the body; API clients do (Bearer use).
   */
  private respond(
    req: FastifyRequest,
    reply: FastifyReply,
    r: Awaited<ReturnType<AuthController['issue']>>,
  ) {
    reply.header('set-cookie', sessionCookie(this.cfg, r.token));
    if (req.headers[CLIENT_HEADER] === 'web') {
      const { token: _omitted, ...rest } = r;
      return rest;
    }
    return r;
  }

  @Public()
  @Post('auth/signup')
  async signup(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!this.cfg.ALLOW_SIGNUP) throw new ApiError('FORBIDDEN', 'Sign-up is disabled.');
    const b = parseBody(Signup, body);
    await this.throttle(`signup:${req.ip}`, this.cfg.AUTH_THROTTLE_MAX);
    const passwordHash = await hashPassword(b.password);
    const created = await withSystem(this.db, 'auth: signup creates user + org', async (tx) => {
      if (await tx.user.findUnique({ where: { email: b.email } }))
        throw new ApiError('CONFLICT', 'Email already registered.');
      const user = await tx.user.create({
        data: { email: b.email, name: b.name ?? null, passwordHash },
      });
      const org = await tx.org.create({ data: { name: b.orgName, slug: slugify(b.orgName) } });
      await tx.membership.create({ data: { orgId: org.id, userId: user.id, role: 'owner' } });
      await tx.policy.create({ data: { orgId: org.id, allow: [], deny: [] } });
      await auditAction(
        tx,
        { userId: user.id, orgId: org.id, role: 'owner', admin: false, email: b.email },
        'org.created',
        org.id,
        { name: b.orgName },
      );
      return user;
    });
    return this.respond(req, reply, await this.issue(created.id, created.email, false));
  }

  @Public()
  @Post('auth/login')
  async login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const b = parseBody(Login, body);
    await this.throttle(`login:${req.ip}:${b.email}`, this.cfg.AUTH_THROTTLE_MAX);
    const user = await withSystem(this.db, 'auth: login lookup by email', (tx) =>
      tx.user.findUnique({ where: { email: b.email } }),
    );
    // Constant-ish time: always run the KDF.
    const ok = await verifyPassword(
      b.password,
      user?.passwordHash ??
        'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    );
    if (!user || !ok) throw new ApiError('UNAUTHENTICATED', 'Invalid email or password.');
    return this.respond(
      req,
      reply,
      await this.issue(user.id, user.email, user.isPlatformAdmin, b.orgId),
    );
  }

  @Post('auth/switch-org')
  async switchOrg(
    @Session() s: SessionClaims,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const b = parseBody(SwitchOrg, body);
    const r = await this.issue(s.userId, s.email, s.admin, b.orgId);
    await this.revoke(s);
    return this.respond(req, reply, r);
  }

  /** Revoke the current session id until its natural expiry. */
  private async revoke(s: Pick<SessionClaims, 'sid' | 'exp'>): Promise<void> {
    if (!s.sid) return;
    const ttl = Math.max(1, (s.exp ?? 0) - Math.floor(Date.now() / 1000));
    await this.redis.set(revokedSessionKey(s.sid), '1', 'EX', ttl);
  }

  /** Sign out: revoke the session (cookie or Bearer) and clear the cookie. Always 204. */
  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const token = bearer ?? readCookie(req.headers.cookie, sessionCookieName(this.cfg));
    if (token) {
      const claims = await this.jwt.verifySession(token).catch(() => null);
      if (claims) await this.revoke(claims);
    }
    reply.header('set-cookie', clearedSessionCookie(this.cfg));
  }

  @Get('me')
  async me(@Session() s: SessionClaims) {
    const r = await this.issue(s.userId, s.email, s.admin, s.orgId);
    return { user: r.user, org: r.org, orgs: r.orgs };
  }
}
