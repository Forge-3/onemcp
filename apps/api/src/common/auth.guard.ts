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
import { JwtService, type Role, type SessionClaims } from '../identity/jwt.service.js';
import { ApiError } from './http-error.js';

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
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtService) private readonly jwt: JwtService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (!m) throw new ApiError('UNAUTHENTICATED', 'Missing session token.');
    try {
      req.session = await this.jwt.verifySession(m[1]!);
    } catch {
      throw new ApiError('UNAUTHENTICATED', 'Invalid or expired session.');
    }
    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets) && !req.session.admin) {
      throw new ApiError('FORBIDDEN', 'Platform admin only.');
    }
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    if (roles && !roles.includes(req.session.role) && !req.session.admin) {
      throw new ApiError('FORBIDDEN', `Requires role: ${roles.join(' or ')}.`);
    }
    return true;
  }
}
