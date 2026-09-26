import { createDb, withSystem } from '@onemcp/db';
import { hashPassword } from '@onemcp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomSlug } from '../../gateway/test/helpers.js';
import { WorkersService } from '../src/workers/workers.service.js';
import { http, startStack, type Stack } from './helpers.js';

const db = createDb({ url: process.env.DATABASE_URL!, max: 2 });
let stack: Stack;
let admin: string;
let member: string;
const slug = randomSlug('mock');

const manifest = (s: string) => `
schema: onemcp/connector@1
provider: { slug: ${s}, name: Studio Test }
adapter: http-manifest
base_url: https://api.studio-test.example
egress: { allow_hosts: [api.studio-test.example] }
legal: { resale_approved: false }
capabilities:
  - id: ${s}.data.get
    title: Get data
    summary: Frobnicated studio test data by id.
    request: { method: GET, path: /data }
    input_schema: { type: object, properties: {} }
`;

beforeAll(async () => {
  stack = await startStack();
  const email = `op-${Date.now()}@test.dev`;
  const pw = await hashPassword('password123');
  await withSystem(db, 't', async (tx) => {
    const u = await tx.user.create({ data: { email, passwordHash: pw, isPlatformAdmin: true } });
    const o = await tx.org.create({ data: { name: 'Operator', slug: `op-${Date.now()}` } });
    await tx.membership.create({ data: { orgId: o.id, userId: u.id, role: 'owner' } });
  });
  admin = (await http(stack.apiUrl, 'POST', '/v1/auth/login', { email, password: 'password123' }))
    .body.token;
  member = (
    await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `m-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Member Co',
    })
  ).body.token;
});
afterAll(async () => {
  await stack?.close();
  await db.$disconnect();
});

describe('Connector Studio workflow (OMCP-701/705)', () => {
  it('only platform admins can import', async () => {
    expect(
      (
        await http(
          stack.apiUrl,
          'POST',
          '/v1/admin/catalog/import',
          { kind: 'manifest', content: manifest(slug) },
          member,
        )
      ).status,
    ).toBe(403);
  });

  it('import → review → checklist → publish → auto-review on MCP rug-pull', async () => {
    const bad = await http(
      stack.apiUrl,
      'POST',
      '/v1/admin/catalog/import',
      {
        kind: 'manifest',
        content: manifest(slug).replace('api.studio-test.example] }', 'other.example] }'),
      },
      admin,
    );
    expect(bad.body.ok).toBe(false);
    const r = await http(
      stack.apiUrl,
      'POST',
      '/v1/admin/catalog/import',
      { kind: 'manifest', content: manifest(slug) },
      admin,
    );
    expect(r.body).toMatchObject({ ok: true, status: 'review' });
    const versionId = r.body.versionId as string;
    const catalog = await http(stack.apiUrl, 'GET', '/v1/catalog');
    expect(catalog.body.find((c: { slug: string }) => c.slug === slug)).toBeUndefined();

    const partial = await http(
      stack.apiUrl,
      'POST',
      `/v1/admin/catalog/versions/${versionId}/approve`,
      { checklist: { tos_reviewed: true } },
      admin,
    );
    expect(partial.status).toBe(400);
    const checklist = Object.fromEntries(
      (
        await http(stack.apiUrl, 'GET', `/v1/admin/catalog/versions/${versionId}`, undefined, admin)
      ).body.checklist.map((c: { id: string }) => [c.id, true]),
    );
    const ok = await http(
      stack.apiUrl,
      'POST',
      `/v1/admin/catalog/versions/${versionId}/approve`,
      { checklist },
      admin,
    );
    expect(ok.body.status).toBe('published');
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/catalog')).body.find(
        (c: { slug: string }) => c.slug === slug,
      ),
    ).toBeTruthy();

    const v = await withSystem(db, 't', (tx) =>
      tx.connectorVersion.findUniqueOrThrow({ where: { id: versionId } }),
    );
    await stack.api
      .get(WorkersService)
      .onMcpToolChanged({
        connector: slug,
        capabilityId: `${slug}.data.get`,
        tool: 'x',
        reason: 'definition changed',
        manifestHash: v.manifestHash,
      });
    const after = await withSystem(db, 't', (tx) =>
      tx.connectorVersion.findUniqueOrThrow({
        where: { id: versionId },
        include: { connector: true },
      }),
    );
    expect(after.status).toBe('review');
    expect(after.connector.currentVersionId).toBeNull();
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/admin/audit/verify', undefined, admin)).body.ok,
    ).toBe(true);
  });
});
