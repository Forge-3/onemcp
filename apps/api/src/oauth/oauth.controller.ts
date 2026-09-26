import { createHash, randomBytes } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { withSystem, type Db } from '@onemcp/db';
import { randomToken, sha256Hex, verifyPassword } from '@onemcp/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { Public, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { JwtService, type SessionClaims } from '../identity/jwt.service.js';
import { DB, REDIS } from '../infra/tokens.js';

const DEFAULT_SCOPES = ['search', 'describe', 'call', 'balance'];
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 30 * 86_400_000;

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

function isAllowedRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      return true;
    // Native apps (Claude Desktop, Cursor) may use private-use URI schemes.
    return (
      /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:$/.test(u.protocol) ||
      u.protocol === 'cursor:' ||
      u.protocol === 'vscode:'
    );
  } catch {
    return false;
  }
}

const Register = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.enum(['none']).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  scope: z.string().optional(),
});

interface AuthorizeParams {
  response_type?: string | undefined;
  client_id?: string | undefined;
  redirect_uri?: string | undefined;
  code_challenge?: string | undefined;
  code_challenge_method?: string | undefined;
  state?: string | undefined;
  scope?: string | undefined;
  resource?: string | undefined;
}

/**
 * OAuth 2.1 Authorization Server for MCP clients (authorization code + PKCE S256, dynamic client
 * registration, refresh token rotation). Access tokens are EdDSA JWTs verified by the gateway via JWKS.
 */
@Controller()
export class OAuthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
  ) {}

  private get resource(): string {
    return new URL('/mcp', this.cfg.GATEWAY_PUBLIC_URL).toString();
  }

  private metadata() {
    const base = this.cfg.API_PUBLIC_URL.replace(/\/$/, '');
    return {
      issuer: this.jwt.issuer,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      jwks_uri: `${base}/oauth/jwks`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: DEFAULT_SCOPES,
    };
  }

  @Public()
  @Get('.well-known/oauth-authorization-server')
  @Header('cache-control', 'public, max-age=300')
  asMetadata() {
    return this.metadata();
  }

  @Public()
  @Get('.well-known/openid-configuration')
  oidcMetadata() {
    return this.metadata();
  }

  @Public()
  @Get('oauth/jwks')
  @Header('cache-control', 'public, max-age=300')
  jwks() {
    return this.jwt.jwks();
  }

  /** RFC 7591 dynamic client registration (public clients only). */
  @Public()
  @Post('oauth/register')
  @HttpCode(201)
  async register(@Body() body: unknown, @Req() req: FastifyRequest) {
    const k = `omcp:api:throttle:dcr:${req.ip}`;
    if ((await this.redis.incr(k)) > 30)
      throw new ApiError('RATE_LIMITED', 'Too many registrations.');
    await this.redis.expire(k, 3600);
    const r = Register.safeParse(body);
    if (!r.success)
      return { error: 'invalid_client_metadata', error_description: r.error.issues[0]?.message };
    const bad = r.data.redirect_uris.find((u) => !isAllowedRedirect(u));
    if (bad)
      return {
        error: 'invalid_redirect_uri',
        error_description: `Redirect URI not allowed: ${bad}`,
      };
    const id = `mcp_${randomBytes(12).toString('base64url')}`;
    const client = await this.db.oAuthClient.create({
      data: { id, name: r.data.client_name ?? 'MCP client', redirectUris: r.data.redirect_uris },
    });
    return {
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  }

  private async validateAuthorize(p: AuthorizeParams): Promise<string | null> {
    if (p.response_type !== 'code') return 'response_type must be "code".';
    if (!p.client_id) return 'Missing client_id.';
    const client = await this.db.oAuthClient.findUnique({ where: { id: p.client_id } });
    if (!client) return 'Unknown client.';
    if (!p.redirect_uri || !client.redirectUris.includes(p.redirect_uri))
      return 'redirect_uri is not registered for this client.';
    if (!p.code_challenge || p.code_challenge_method !== 'S256')
      return 'PKCE with S256 is required.';
    if (p.resource && p.resource.replace(/\/$/, '') !== this.resource.replace(/\/$/, ''))
      return 'Unknown resource.';
    return null;
  }

  private page(p: AuthorizeParams, clientName: string, error?: string): string {
    const hidden = (Object.entries(p) as [string, string | undefined][])
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v!)}">`)
      .join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · onemcp</title><style>
body{font-family:system-ui,sans-serif;background:#0b1020;color:#e6e9f2;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#141b33;padding:28px;border-radius:14px;width:min(360px,90vw);box-shadow:0 10px 40px #0006}
h1{font-size:20px;margin:0 0 4px}p{color:#9aa3bd;font-size:14px}label{display:block;font-size:13px;margin:12px 0 4px}
input[type=email],input[type=password]{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #2a3558;background:#0b1020;color:#fff}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#6d5efc;color:#fff;font-weight:600;cursor:pointer}
.err{background:#3b1520;color:#ffb4c0;padding:8px;border-radius:8px;font-size:13px}.scopes{font-size:13px;color:#c7cde0}</style></head>
<body><form method="post" action="/oauth/authorize">${hidden}
<h1>onemcp</h1><p><b>${esc(clientName)}</b> wants to access onemcp on your behalf.</p>
<div class="scopes">Access: search and call data sources, read balance. Paid calls are charged to your organization.</div>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<label>Email</label><input type="email" name="email" required autocomplete="username">
<label>Password</label><input type="password" name="password" required autocomplete="current-password">
<button type="submit" name="decision" value="allow">Sign in and allow</button></form></body></html>`;
  }

  @Public()
  @Get('oauth/authorize')
  async authorizeForm(@Query() q: AuthorizeParams, @Res() reply: FastifyReply) {
    const err = await this.validateAuthorize(q);
    if (err)
      return reply
        .status(400)
        .type('text/html')
        .send(`<p>Invalid authorization request: ${esc(err)}</p>`);
    const client = await this.db.oAuthClient.findUniqueOrThrow({ where: { id: q.client_id! } });
    return reply
      .type('text/html')
      .header('x-frame-options', 'DENY')
      .send(this.page(q, client.name));
  }

  @Public()
  @Post('oauth/authorize')
  async authorize(
    @Body() body: AuthorizeParams & { email?: string; password?: string; decision?: string },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const p: AuthorizeParams = {
      response_type: body.response_type,
      client_id: body.client_id,
      redirect_uri: body.redirect_uri,
      code_challenge: body.code_challenge,
      code_challenge_method: body.code_challenge_method,
      state: body.state,
      scope: body.scope,
      resource: body.resource,
    };
    const err = await this.validateAuthorize(p);
    if (err)
      return reply
        .status(400)
        .type('text/html')
        .send(`<p>Invalid authorization request: ${esc(err)}</p>`);
    const client = await this.db.oAuthClient.findUniqueOrThrow({ where: { id: p.client_id! } });
    const k = `omcp:api:throttle:oauth:${req.ip}`;
    if ((await this.redis.incr(k)) > 20)
      return reply
        .status(429)
        .type('text/html')
        .send(this.page(p, client.name, 'Too many attempts, try later.'));
    await this.redis.expire(k, 300);

    const email = String(body.email ?? '').toLowerCase();
    const user = await withSystem(this.db, 'oauth login lookup', (tx) =>
      tx.user.findUnique({
        where: { email },
        include: { memberships: { orderBy: { createdAt: 'asc' } } },
      }),
    );
    const ok = user?.passwordHash
      ? await verifyPassword(String(body.password ?? ''), user.passwordHash)
      : false;
    if (!user || !ok || user.memberships.length === 0)
      return reply
        .status(401)
        .type('text/html')
        .send(this.page(p, client.name, 'Invalid email or password.'));

    const requested = (p.scope ?? '').split(' ').filter((s) => DEFAULT_SCOPES.includes(s));
    const scopes = requested.length ? requested : DEFAULT_SCOPES;
    const code = randomToken(32);
    await this.db.oAuthCode.create({
      data: {
        codeHash: sha256Hex(code),
        clientId: client.id,
        userId: user.id,
        orgId: user.memberships[0]!.orgId,
        redirectUri: p.redirect_uri!,
        codeChallenge: p.code_challenge!,
        scopes,
        resource: p.resource ?? null,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const to = new URL(p.redirect_uri!);
    to.searchParams.set('code', code);
    if (p.state) to.searchParams.set('state', p.state);
    to.searchParams.set('iss', this.jwt.issuer);
    return reply.status(302).header('location', to.toString()).send();
  }

  private tokenError(reply: FastifyReply, error: string, description: string) {
    return reply
      .status(400)
      .header('cache-control', 'no-store')
      .send({ error, error_description: description });
  }

  @Public()
  @Post('oauth/token')
  async token(@Body() b: Record<string, string | undefined>, @Res() reply: FastifyReply) {
    if (b.grant_type === 'authorization_code') {
      if (!b.code || !b.code_verifier || !b.client_id || !b.redirect_uri)
        return this.tokenError(reply, 'invalid_request', 'Missing parameters.');
      const hash = sha256Hex(b.code);
      // One-time use: atomically mark used.
      const used = await this.db.oAuthCode.updateMany({
        where: { codeHash: hash, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      const row = await this.db.oAuthCode.findUnique({ where: { codeHash: hash } });
      if (used.count !== 1 || !row)
        return this.tokenError(reply, 'invalid_grant', 'Code is invalid, expired or already used.');
      if (row.clientId !== b.client_id || row.redirectUri !== b.redirect_uri)
        return this.tokenError(reply, 'invalid_grant', 'Client or redirect mismatch.');
      const challenge = createHash('sha256').update(b.code_verifier).digest('base64url');
      if (challenge !== row.codeChallenge)
        return this.tokenError(reply, 'invalid_grant', 'PKCE verification failed.');
      return reply
        .status(200)
        .header('cache-control', 'no-store')
        .send(
          await this.issueTokens(row.userId, row.orgId, row.clientId, row.scopes, row.resource),
        );
    }
    if (b.grant_type === 'refresh_token') {
      if (!b.refresh_token || !b.client_id)
        return this.tokenError(reply, 'invalid_request', 'Missing parameters.');
      const hash = sha256Hex(b.refresh_token);
      const revoked = await this.db.oAuthRefreshToken.updateMany({
        where: {
          tokenHash: hash,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          clientId: b.client_id,
        },
        data: { revokedAt: new Date() },
      });
      const row = await this.db.oAuthRefreshToken.findUnique({ where: { tokenHash: hash } });
      if (revoked.count !== 1 || !row)
        return this.tokenError(reply, 'invalid_grant', 'Refresh token is invalid.');
      return reply
        .status(200)
        .header('cache-control', 'no-store')
        .send(
          await this.issueTokens(row.userId, row.orgId, row.clientId, row.scopes, row.resource),
        );
    }
    return this.tokenError(
      reply,
      'unsupported_grant_type',
      'Use authorization_code or refresh_token.',
    );
  }

  private async issueTokens(
    userId: string,
    orgId: string,
    clientId: string,
    scopes: string[],
    resource: string | null,
  ) {
    const access = await this.jwt.signAccessToken({
      userId,
      orgId,
      scopes,
      clientId,
      audience: resource ?? this.resource,
      ttlS: ACCESS_TTL_S,
    });
    const refresh = randomToken(32);
    await this.db.oAuthRefreshToken.create({
      data: {
        tokenHash: sha256Hex(refresh),
        clientId,
        userId,
        orgId,
        scopes,
        resource,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      },
    });
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopes.join(' '),
    };
  }

  /** Short-lived gateway token for the dashboard playground (acts as the signed-in user's org). */
  @Post('v1/playground/token')
  async playgroundToken(@Session() s: SessionClaims) {
    const token = await this.jwt.signAccessToken({
      userId: s.userId,
      orgId: s.orgId,
      scopes: DEFAULT_SCOPES,
      clientId: 'onemcp-dashboard',
      audience: this.resource,
      ttlS: 900,
    });
    return { token, endpoint: this.resource, expiresIn: 900 };
  }
}
