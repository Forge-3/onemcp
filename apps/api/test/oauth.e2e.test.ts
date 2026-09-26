import { createHash, randomBytes } from 'node:crypto';
import { createDb, withSystem } from '@onemcp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, mcpClient } from '../../gateway/test/helpers.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
const email = `oauth-${Date.now()}@test.dev`;

beforeAll(async () => {
  stack = await startStack({ BILLING_DEMO_TOPUP: 'true' });
  await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
    email,
    password: 'password123',
    orgName: 'OAuth Co',
  });
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

const form = (data: Record<string, string>) => new URLSearchParams(data).toString();

describe('OAuth 2.1 for MCP (OMCP-403)', () => {
  it('exposes AS metadata, JWKS and protected resource metadata', async () => {
    const as = await http(stack.apiUrl, 'GET', '/.well-known/oauth-authorization-server');
    expect(as.body.code_challenge_methods_supported).toEqual(['S256']);
    const jwks = await http(stack.apiUrl, 'GET', '/oauth/jwks');
    expect(jwks.body.keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA' });
    const prm = await http(stack.gatewayUrl, 'GET', '/.well-known/oauth-protected-resource');
    expect(prm.body.authorization_servers).toEqual([stack.apiUrl]);
  });

  it('DCR → authorize (PKCE) → token → gateway call → refresh rotation', async () => {
    const redirect = 'http://127.0.0.1:33418/callback';
    const reg = await http(stack.apiUrl, 'POST', '/oauth/register', {
      client_name: 'Test Client',
      redirect_uris: [redirect],
    });
    expect(reg.status).toBe(201);
    const clientId = reg.body.client_id as string;
    const bad = await http(stack.apiUrl, 'POST', '/oauth/register', {
      redirect_uris: ['http://evil.example/cb'],
    });
    expect(bad.body.error).toBe('invalid_redirect_uri');

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      resource: `${stack.gatewayUrl}/mcp`,
    };
    const page = await fetch(`${stack.apiUrl}/oauth/authorize?${form(params)}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Test Client');
    const wrongRedirect = await fetch(
      `${stack.apiUrl}/oauth/authorize?${form({ ...params, redirect_uri: 'https://evil.example/cb' })}`,
    );
    expect(wrongRedirect.status).toBe(400);

    const badLogin = await fetch(`${stack.apiUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ ...params, email, password: 'nope' }),
    });
    expect(badLogin.status).toBe(401);
    const login = await fetch(`${stack.apiUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ ...params, email, password: 'password123' }),
    });
    expect(login.status).toBe(302);
    const loc = new URL(login.headers.get('location')!);
    expect(loc.searchParams.get('state')).toBe('xyz');
    const code = loc.searchParams.get('code')!;

    const tokenReq = (body: Record<string, string>) =>
      fetch(`${stack.apiUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form(body),
      }).then(async (r) => ({
        status: r.status,
        body: (await r.json()) as Record<string, string>,
      }));
    const wrongVerifier = await tokenReq({
      grant_type: 'authorization_code',
      code,
      code_verifier: 'x'.repeat(43),
      client_id: clientId,
      redirect_uri: redirect,
    });
    expect(wrongVerifier.body.error).toBe('invalid_grant');
    // The failed attempt consumed the code (one-time use) — get a fresh one.
    const login2 = await fetch(`${stack.apiUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ ...params, email, password: 'password123' }),
    });
    const code2 = new URL(login2.headers.get('location')!).searchParams.get('code')!;
    const tok = await tokenReq({
      grant_type: 'authorization_code',
      code: code2,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirect,
    });
    expect(tok.status).toBe(200);
    expect(tok.body.token_type).toBe('Bearer');
    const reuse = await tokenReq({
      grant_type: 'authorization_code',
      code: code2,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirect,
    });
    expect(reuse.body.error).toBe('invalid_grant');

    const client = await mcpClient(`${stack.gatewayUrl}/mcp`, tok.body.access_token!);
    const bal = await callTool(client, 'onemcp_balance', {});
    expect(bal.body.mode).toBe('prepaid');
    await client.close();

    const refreshed = await tokenReq({
      grant_type: 'refresh_token',
      refresh_token: tok.body.refresh_token!,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    const old = await tokenReq({
      grant_type: 'refresh_token',
      refresh_token: tok.body.refresh_token!,
      client_id: clientId,
    });
    expect(old.body.error).toBe('invalid_grant');
  });

  it('gateway rejects tokens for another audience or forged signatures', async () => {
    const res = await fetch(`${stack.gatewayUrl}/mcp`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl',
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(res.status).toBe(401);
    const user = await withSystem(db, 't', (tx) =>
      tx.user.findUniqueOrThrow({ where: { email }, include: { memberships: true } }),
    );
    const { JwtService } = await import('../src/identity/jwt.service.js');
    const jwt = stack.api.get(JwtService);
    const wrongAud = await jwt.signAccessToken({
      userId: user.id,
      orgId: user.memberships[0]!.orgId,
      scopes: ['*'],
      clientId: 'x',
      audience: 'https://other.example/mcp',
    });
    const res2 = await fetch(`${stack.gatewayUrl}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${wrongAud}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res2.status).toBe(401);
  });
});
