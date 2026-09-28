import type { ApiConfig } from '../config/config.js';

/**
 * Dashboard session cookie (OMCP-808, ADR-0009/0011). The SPA never sees the token: it is an
 * httpOnly cookie on the API host. Over https the `__Host-` prefix pins it to this exact host.
 * CSRF: cookie-authenticated unsafe requests must carry CSRF_HEADER and an allow-listed Origin
 * (the custom header forces a CORS preflight, which only the dashboard origin passes).
 */
export const SESSION_TTL_S = 12 * 60 * 60;
export const CSRF_HEADER = 'x-onemcp-csrf';
/** The SPA sends this on sign-in so the token stays out of the response body. */
export const CLIENT_HEADER = 'x-onemcp-client';

export function secureCookies(cfg: Pick<ApiConfig, 'API_PUBLIC_URL'>): boolean {
  return new URL(cfg.API_PUBLIC_URL).protocol === 'https:';
}

export function sessionCookieName(cfg: Pick<ApiConfig, 'API_PUBLIC_URL'>): string {
  return secureCookies(cfg) ? '__Host-omcp_session' : 'omcp_session';
}

function serialize(cfg: Pick<ApiConfig, 'API_PUBLIC_URL'>, value: string, maxAge: number): string {
  const parts = [
    `${sessionCookieName(cfg)}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secureCookies(cfg)) parts.push('Secure');
  return parts.join('; ');
}

export function sessionCookie(cfg: Pick<ApiConfig, 'API_PUBLIC_URL'>, token: string): string {
  return serialize(cfg, token, SESSION_TTL_S);
}

export function clearedSessionCookie(cfg: Pick<ApiConfig, 'API_PUBLIC_URL'>): string {
  return serialize(cfg, '', 0);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || undefined;
  }
  return undefined;
}

export function allowedOrigins(
  cfg: Pick<ApiConfig, 'WEB_PUBLIC_URL' | 'CORS_ORIGINS'>,
): Set<string> {
  return new Set([
    new URL(cfg.WEB_PUBLIC_URL).origin,
    ...cfg.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]);
}

/** Redis key marking a signed-out session id until the token would have expired anyway. */
export const revokedSessionKey = (sid: string) => `omcp:api:session:revoked:${sid}`;
