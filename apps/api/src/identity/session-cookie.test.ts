import { describe, expect, it } from 'vitest';
import {
  allowedOrigins,
  clearedSessionCookie,
  readCookie,
  sessionCookie,
  sessionCookieName,
} from './session-cookie.js';

const https = { API_PUBLIC_URL: 'https://api.example.com' };
const http = { API_PUBLIC_URL: 'http://localhost:4100' };

describe('session cookie', () => {
  it('uses a __Host- Secure cookie over https', () => {
    expect(sessionCookieName(https)).toBe('__Host-omcp_session');
    const c = sessionCookie(https, 'tok');
    expect(c).toBe(
      '__Host-omcp_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure',
    );
    expect(c).not.toMatch(/Domain=/);
  });

  it('drops Secure and the prefix on plain-http development', () => {
    expect(sessionCookie(http, 'tok')).toBe(
      'omcp_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200',
    );
    expect(clearedSessionCookie(http)).toBe(
      'omcp_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    );
  });

  it('reads the exact cookie name only', () => {
    expect(readCookie('a=1; omcp_session=xyz; b=2', 'omcp_session')).toBe('xyz');
    expect(readCookie('x_omcp_session=evil', 'omcp_session')).toBeUndefined();
    expect(readCookie('omcp_session=', 'omcp_session')).toBeUndefined();
    expect(readCookie(undefined, 'omcp_session')).toBeUndefined();
  });

  it('allows only the dashboard origin plus explicit extras', () => {
    const o = allowedOrigins({
      WEB_PUBLIC_URL: 'https://app.example.com/some/path',
      CORS_ORIGINS: ' https://staging.example.com ,',
    });
    expect([...o].sort()).toEqual(['https://app.example.com', 'https://staging.example.com']);
  });
});
