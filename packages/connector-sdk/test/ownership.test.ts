import { describe, expect, it } from 'vitest';
import { validateManifest, type ConnectorManifest } from '../src/index.js';
import { ownershipIssues } from '../src/publish/index.js';

function build(over: { slug?: string; pricing?: unknown; extra?: Record<string, unknown> } = {}) {
  const slug = over.slug ?? 'acme';
  return validateManifest({
    schema: 'onemcp/connector@1',
    provider: { slug, name: 'Acme' },
    adapter: 'http-manifest',
    base_url: 'https://api.acme.test/v1',
    egress: { allow_hosts: ['api.acme.test'] },
    ...(over.pricing ? { pricing: over.pricing } : {}),
    legal: { resale_approved: false },
    capabilities: [
      {
        id: `${slug}.items.get`,
        title: 'Get item',
        summary: 'Get an item by its identifier.',
        request: { method: 'GET', path: '/items/{{args.id}}' },
        input_schema: { type: 'object', properties: { id: { type: 'string' } } },
      },
    ],
    ...over.extra,
  });
}

function ok(over: Parameters<typeof build>[0] = {}): ConnectorManifest {
  const r = build(over);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.manifest;
}

describe('manifest fields for developer connectors', () => {
  it('accepts owner metadata and a seller price', () => {
    const m = ok({
      slug: 'x_acme',
      pricing: { seller_per_call_micros: 2500, platform_fee_micros: 0 },
      extra: {
        version: '1.2.0',
        source_url: 'https://api.acme.test/openapi.json',
      },
    });
    expect(m.pricing?.seller_per_call_micros).toBe(2500);
    expect(m.version).toBe('1.2.0');
  });

  it('rejects a malformed version', () => {
    expect(build({ extra: { version: 'v1' } }).ok).toBe(false);
  });

  it('does not add defaults, so existing manifests keep their hash', () => {
    const m = ok({ pricing: { platform_fee_micros: 100 } });
    expect(m.pricing).toBeDefined();
    expect('seller_per_call_micros' in (m.pricing ?? {})).toBe(false);
    expect('version' in m).toBe(false);
    expect('source_url' in m).toBe(false);
  });

  it('rejects a seller price combined with an upstream cost', () => {
    const r = build({
      slug: 'x_acme',
      pricing: { seller_per_call_micros: 10, upstream_per_call_micros: 5 },
    });
    expect(r.ok).toBe(false);
  });
});

describe('ownershipIssues', () => {
  it('lets a platform connector through', () => {
    expect(ownershipIssues(ok(), { ownerOrgId: null })).toEqual([]);
    expect(ownershipIssues(ok(), {})).toEqual([]);
  });

  it('keeps the developer namespace out of platform connectors', () => {
    const issues = ownershipIssues(ok({ slug: 'x_acme' }), { ownerOrgId: null });
    expect(issues.map((i) => i.path)).toContain('provider.slug');
  });

  it('forbids a seller price on a platform connector', () => {
    const m = ok({ slug: 'acme', pricing: { seller_per_call_micros: 10 } });
    const issues = ownershipIssues(m, { ownerOrgId: null });
    expect(issues.map((i) => i.path)).toContain('pricing.seller_per_call_micros');
  });

  it('accepts a developer connector in the x_ namespace with a seller price', () => {
    const m = ok({ slug: 'x_acme', pricing: { seller_per_call_micros: 10 } });
    expect(ownershipIssues(m, { ownerOrgId: 'org_1' })).toEqual([]);
  });

  it('rejects a developer connector that squats a well-known name', () => {
    const issues = ownershipIssues(ok({ slug: 'coingecko' }), { ownerOrgId: 'org_1' });
    expect(issues.map((i) => i.path)).toContain('provider.slug');
  });

  it('rejects a developer connector claiming an upstream cost', () => {
    const m = ok({
      slug: 'x_acme',
      pricing: { upstream_per_call_micros: 5 },
      extra: { auth: { type: 'bearer', credential: 'acme', byok: 'required' } },
    });
    const issues = ownershipIssues(m, { ownerOrgId: 'org_1' });
    expect(issues.map((i) => i.path)).toContain('pricing.upstream_per_call_micros');
  });

  it('never lets an author approve their own connector', () => {
    const m = ok({ slug: 'x_acme' });
    const issues = ownershipIssues(m, { ownerOrgId: 'org_1', approve: true });
    expect(issues.map((i) => i.path)).toContain('(publish)');
  });
});
