import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from './helpers.js';

/** Dashboard session in an httpOnly cookie + CSRF (OMCP-808). */
let stack: Stack;
const WEB = 'http://localhost:3000';
const email = `session-${Date.now()}@test.dev`;

beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.close();
});

interface Res {
  status: number;
  body: Record<string, unknown> | null;
  setCookie: string | null;
}

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
): Promise<Res> {
  const res = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    body: opts.body === undefined ? null : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    setCookie: res.headers.get('set-cookie'),
  };
}

const webHeaders = { origin: WEB, 'x-onemcp-csrf': '1', 'x-onemcp-client': 'web' };
const cookieOf = (setCookie: string | null) => setCookie!.split(';')[0]!;

async function signInAsWeb(): Promise<string> {
  const r = await call('POST', '/v1/auth/login', {
    body: { email, password: 'password123' },
    headers: webHeaders,
  });
  expect(r.status).toBe(201);
  return cookieOf(r.setCookie);
}

describe('dashboard session cookie', () => {
  it('sets an httpOnly SameSite cookie and keeps the token out of the web response', async () => {
    const signup = await call('POST', '/v1/auth/signup', {
      body: { email, password: 'password123', orgName: 'Cookie Co' },
      headers: webHeaders,
    });
    expect(signup.status).toBe(201);
    expect(signup.body).not.toHaveProperty('token');
    expect(signup.body).toHaveProperty('user.email', email);
    expect(signup.setCookie).toMatch(
      /^omcp_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200/,
    );

    const me = await call('GET', '/v1/me', { cookie: cookieOf(signup.setCookie) });
    expect(me.status).toBe(200);
    expect(me.body).toHaveProperty('user.email', email);
  });

  it('still returns the token to API clients (Bearer use)', async () => {
    const r = await call('POST', '/v1/auth/login', { body: { email, password: 'password123' } });
    expect(typeof r.body?.token).toBe('string');
    const me = await call('GET', '/v1/me', {
      headers: { authorization: `Bearer ${String(r.body!.token)}` },
    });
    expect(me.status).toBe(200);
  });

  it('refuses cookie-authenticated writes without the CSRF header or from a foreign origin', async () => {
    const cookie = await signInAsWeb();
    const body = { name: 'csrf-key' };
    const noHeader = await call('POST', '/v1/api-keys', { cookie, body, headers: { origin: WEB } });
    expect(noHeader.status).toBe(403);
    const foreign = await call('POST', '/v1/api-keys', {
      cookie,
      body,
      headers: { origin: 'https://evil.example', 'x-onemcp-csrf': '1' },
    });
    expect(foreign.status).toBe(403);
    const noOrigin = await call('POST', '/v1/api-keys', {
      cookie,
      body,
      headers: { 'x-onemcp-csrf': '1' },
    });
    expect(noOrigin.status).toBe(403);
    const ok = await call('POST', '/v1/api-keys', { cookie, body, headers: webHeaders });
    expect(ok.status).toBe(201);
  });

  it('answers CORS preflight only for the dashboard origin, with credentials', async () => {
    const pre = (origin: string) =>
      fetch(`${stack.apiUrl}/v1/api-keys`, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-onemcp-csrf',
        },
      });
    const good = await pre(WEB);
    expect(good.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(good.headers.get('access-control-allow-credentials')).toBe('true');
    const bad = await pre('https://evil.example');
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('sign-out revokes the session even if the cookie is replayed', async () => {
    const cookie = await signInAsWeb();
    expect((await call('GET', '/v1/me', { cookie })).status).toBe(200);
    const out = await call('POST', '/v1/auth/logout', { cookie, headers: webHeaders });
    expect(out.status).toBe(204);
    expect(out.setCookie).toMatch(/omcp_session=; .*Max-Age=0/);
    expect((await call('GET', '/v1/me', { cookie })).status).toBe(401);
  });

  it('switching organization revokes the previous session token', async () => {
    const cookie = await signInAsWeb();
    const me = await call('GET', '/v1/me', { cookie });
    const orgId = (me.body!.org as { id: string }).id;
    const sw = await call('POST', '/v1/auth/switch-org', {
      cookie,
      body: { orgId },
      headers: webHeaders,
    });
    expect(sw.status).toBe(201);
    expect(sw.body).not.toHaveProperty('token');
    expect((await call('GET', '/v1/me', { cookie })).status).toBe(401);
    expect((await call('GET', '/v1/me', { cookie: cookieOf(sw.setCookie) })).status).toBe(200);
  });

  it('rejects a tampered cookie', async () => {
    const cookie = await signInAsWeb();
    const tampered = `${cookie.slice(0, -4)}AAAA`;
    expect((await call('GET', '/v1/me', { cookie: tampered })).status).toBe(401);
  });
});
