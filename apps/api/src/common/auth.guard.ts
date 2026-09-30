import {
  createParamDecorator,
  Inject,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { adminMfaRequired, CONFIG, type ApiConfig } from '../config/config.js';
import { JwtService, type Role, type SessionClaims } from '../identity/jwt.service.js';
import {
  allowedOrigins,
  CSRF_HEADER,
  readCookie,
  revokedSessionKey,
  sessionCookieName,
} from '../identity/session-cookie.js';
import { REDIS } from '../infra/tokens.js';
import { MfaService } from '../identity/mfa.service.js';
import { ApiError } from './http-error.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const PUBLIC = 'onemcp:public';
export const ROLES = 'onemcp:roles';
export const PLATFORM_ADMIN = 'onemcp:platform-admin';

/** Route without a dashboard session (auth endpoints, webhooks, OAuth, health). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Minimum org roles allowed. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
/** Operator-only (catalog review, margin reports). */
export const PlatformAdmin = () => SetMetadata(PLATFORM_ADMIN, true);

export type AuthedRequest = FastifyRequest & { session?: SessionClaims };

export const Session = createParamDecorator((_: unknown, ctx: ExecutionContext): SessionClaims => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.session) throw new ApiError('UNAUTHENTICATED', 'Not signed in.');
  return req.session;
});

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly origins: Set<string>;
  private readonly cookieName: string;
  private readonly mfaRequired: boolean;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(CONFIG) cfg: ApiConfig,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {
    this.origins = allowedOrigins(cfg);
    this.cookieName = sessionCookieName(cfg);
    this.mfaRequired = adminMfaRequired(cfg);
  }

  /** Bearer token (API clients) or the dashboard session cookie (CSRF-checked). */
  private token(req: AuthedRequest): string {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (m) return m[1]!;
    const cookie = readCookie(req.headers.cookie, this.cookieName);
    if (!cookie) throw new ApiError('UNAUTHENTICATED', 'Missing session token.');
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (!req.headers[CSRF_HEADER] || !origin || !this.origins.has(origin)) {
        throw new ApiError('FORBIDDEN', 'Cross-site request refused.');
      }
    }
    return cookie;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = this.token(req);
    try {
      req.session = await this.jwt.verifySession(token);
    } catch {
      throw new ApiError('UNAUTHENTICATED', 'Invalid or expired session.');
    }
    if (req.session.sid && (await this.redis.exists(revokedSessionKey(req.session.sid)))) {
      throw new ApiError('UNAUTHENTICATED', 'Session signed out.');
    }
    if (
      req.session.mfa &&
      (!req.session.mfaVersion ||
        req.session.mfaVersion !== (await this.mfa.sessionVersion(req.session.userId)))
    ) {
      throw new ApiError('UNAUTHENTICATED', 'Second factor changed; sign in again.');
    }
    // An admin whose sign-in skipped the second factor is an ordinary member until it is done: no admin
    // routes and no admin bypass of the org role checks.
    const adminOk = req.session.admin && (!this.mfaRequired || req.session.mfa === true);
    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets) && !adminOk) {
      throw new ApiError(
        'FORBIDDEN',
        req.session.admin
          ? 'MFA_REQUIRED: platform admins must sign in with a second factor.'
          : 'Platform admin only.',
      );
    }
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    if (roles && !roles.includes(req.session.role) && !adminOk) {
      throw new ApiError('FORBIDDEN', `Requires role: ${roles.join(' or ')}.`);
    }
    return true;
  }
}
