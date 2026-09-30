import {
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { exportJWK, jwtVerify, SignJWT, type JWK } from 'jose';
import { CONFIG, issuer, type ApiConfig } from '../config/config.js';
import { SESSION_TTL_S } from './session-cookie.js';

export type Role = 'owner' | 'admin' | 'member' | 'billing';

export interface SessionClaims {
  userId: string;
  orgId: string;
  role: Role;
  admin: boolean;
  email: string;
  /** The sign-in passed a second factor (TOTP or recovery code). */
  mfa?: boolean;
  mfaVersion?: string;
  /** Session id (JWT `jti`), used to revoke the session on sign-out. */
  sid?: string;
  /** Expiry (epoch seconds). */
  exp?: number;
}

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SESSION_AUD = 'onemcp-dashboard';
const MFA_AUD = 'onemcp-mfa-pending';

/**
 * Dashboard sessions: HS256 (secret shared only with this process).
 * OAuth access tokens for the gateway: EdDSA, key pair derived from AUTH_JWT_SECRET via HKDF (the
 * gateway only needs the public JWKS). Rotate by changing the secret / `kid`.
 */
@Injectable()
export class JwtService {
  private readonly hmacKey: Uint8Array;
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  readonly kid: string;

  constructor(@Inject(CONFIG) private readonly cfg: ApiConfig) {
    this.hmacKey = new Uint8Array(
      hkdfSync('sha256', cfg.AUTH_JWT_SECRET, 'onemcp', 'session-hs256', 32),
    );
    const seed = Buffer.from(
      hkdfSync('sha256', cfg.AUTH_JWT_SECRET, 'onemcp', 'oauth-ed25519', 32),
    );
    this.privateKey = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    this.publicKey = createPublicKey(this.privateKey);
    this.kid = `ed-${Buffer.from(hkdfSync('sha256', seed, 'onemcp', 'kid', 6)).toString('hex')}`;
  }

  get issuer(): string {
    return issuer(this.cfg);
  }

  async signSession(c: SessionClaims, ttl = `${SESSION_TTL_S}s`): Promise<string> {
    return new SignJWT({
      org: c.orgId,
      role: c.role,
      adm: c.admin,
      email: c.email,
      mfa: c.mfa === true,
      ...(c.mfaVersion ? { mfaVersion: c.mfaVersion } : {}),
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(c.userId)
      .setIssuer(this.issuer)
      .setAudience(SESSION_AUD)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(this.hmacKey);
  }

  async verifySession(token: string): Promise<SessionClaims> {
    const { payload } = await jwtVerify(token, this.hmacKey, {
      issuer: this.issuer,
      audience: SESSION_AUD,
      algorithms: ['HS256'],
    });
    return {
      userId: String(payload.sub),
      orgId: String(payload.org),
      role: payload.role as Role,
      admin: payload.adm === true,
      email: String(payload.email ?? ''),
      mfa: payload.mfa === true,
      ...(typeof payload.mfaVersion === 'string' ? { mfaVersion: payload.mfaVersion } : {}),
      ...(payload.jti ? { sid: payload.jti } : {}),
      ...(payload.exp ? { exp: payload.exp } : {}),
    };
  }

  /**
   * Proof that the password step passed, valid for the MFA step only (own audience, so it can never be used
   * as a session). Carries the org the user asked for.
   */
  async signMfaPending(userId: string, orgId: string | undefined, ttl = '300s'): Promise<string> {
    return new SignJWT({ ...(orgId ? { org: orgId } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(this.issuer)
      .setAudience(MFA_AUD)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(this.hmacKey);
  }

  async verifyMfaPending(token: string): Promise<{ userId: string; orgId?: string }> {
    const { payload } = await jwtVerify(token, this.hmacKey, {
      issuer: this.issuer,
      audience: MFA_AUD,
      algorithms: ['HS256'],
    });
    return {
      userId: String(payload.sub),
      ...(typeof payload.org === 'string' ? { orgId: payload.org } : {}),
    };
  }

  /** Access token for the gateway (`aud` = gateway MCP resource). */
  async signAccessToken(p: {
    userId: string;
    orgId: string;
    scopes: string[];
    clientId: string;
    audience: string;
    ttlS?: number;
  }): Promise<string> {
    return new SignJWT({ org_id: p.orgId, scope: p.scopes.join(' '), client_id: p.clientId })
      .setProtectedHeader({ alg: 'EdDSA', kid: this.kid, typ: 'at+jwt' })
      .setSubject(p.userId)
      .setIssuer(this.issuer)
      .setAudience(p.audience)
      .setIssuedAt()
      .setExpirationTime(`${p.ttlS ?? 3600}s`)
      .setJti(crypto.randomUUID())
      .sign(this.privateKey);
  }

  async jwks(): Promise<{ keys: JWK[] }> {
    const jwk = await exportJWK(this.publicKey);
    return { keys: [{ ...jwk, kid: this.kid, alg: 'EdDSA', use: 'sig' }] };
  }
}
