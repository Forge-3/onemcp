import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadManifestDir, parseManifestYaml, validateManifest } from '../src/index.js';

const connectors = join(import.meta.dirname, '../../../connectors');

const base = () => ({
  schema: 'onemcp/connector@1',
  provider: { slug: 'acme', name: 'Acme' },
  adapter: 'http-manifest',
  base_url: 'https://api.acme.test/v1',
  egress: { allow_hosts: ['api.acme.test'] },
  legal: { resale_approved: false },
  capabilities: [
    {
      id: 'acme.items.list',
      title: 'List items',
      summary: 'List items of the acme catalog.',
      request: { method: 'GET', path: '/items/{{args.id}}', query: { q: '{{args.q}}' } },
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string' }, q: { type: 'string' } },
      },
    },
  ],
});

describe('manifest schema (OMCP-103)', () => {
  it.each([
    'coingecko',
    'coingecko_pro',
    'etherscan',
    'ethereum_rpc',
    'nbp',
    'frankfurter',
    'open_meteo',
    'gleif',
    'krs',
    'wikipedia',
    'defillama',
  ])('accepts connectors/%s', async (dir) => {
    const r = await loadManifestDir(join(connectors, dir));
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect(r.manifestHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('accepts a minimal manifest and applies defaults', () => {
    const r = validateManifest(base());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.auth.type).toBe('none');
      expect(r.manifest.defaults.timeout_ms).toBe(8000);
    }
  });

  it('hash is stable and changes with content', () => {
    const a = validateManifest(base());
    const b = validateManifest(base());
    const m = base();
    m.capabilities[0]!.summary = 'Something else entirely.';
    const c = validateManifest(m);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (a.ok && b.ok && c.ok) {
      expect(a.manifestHash).toBe(b.manifestHash);
      expect(a.manifestHash).not.toBe(c.manifestHash);
    }
  });

  const bad: Array<[string, (m: ReturnType<typeof base>) => void, RegExp]> = [
    [
      'id not prefixed with provider',
      (m) => (m.capabilities[0]!.id = 'other.items.list'),
      /id must be acme/,
    ],
    ['id with uppercase', (m) => (m.capabilities[0]!.id = 'acme.Items.list'), /snake_case/],
    ['base_url host not allowlisted', (m) => (m.egress.allow_hosts = ['evil.test']), /allowlisted/],
    [
      'template with unknown arg',
      (m) => (m.capabilities[0]!.request.query = { q: '{{args.nope}}' }),
      /unknown arg/,
    ],
    [
      'template expression',
      (m) => (m.capabilities[0]!.request.query = { q: '{{ args.q.constructor }}' }),
      /only \{\{args/,
    ],
    [
      'template on other scope',
      (m) => (m.capabilities[0]!.request.path = '/x/{{env.SECRET}}'),
      /only \{\{args/,
    ],
    ['summary too long', (m) => (m.capabilities[0]!.summary = 'x'.repeat(161)), /160/],
    [
      'unknown field',
      (m) => ((m as Record<string, unknown>).script = 'rm -rf'),
      /Unrecognized key/,
    ],
    ['duplicate id', (m) => m.capabilities.push({ ...m.capabilities[0]! }), /duplicate/],
  ];
  it.each(bad)('rejects: %s', (_name, mutate, re) => {
    const m = base();
    mutate(m);
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.message).join('\n')).toMatch(re);
  });

  it('legal gate: paid upstream without resale approval must be BYOK-only', () => {
    const m = {
      ...base(),
      pricing: { upstream_per_call_micros: 150, markup_bps: 3000 },
      auth: { type: 'header', name: 'x-key', credential: 'acme', byok: 'allowed' },
    };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
    const ok = validateManifest({ ...m, auth: { ...m.auth, byok: 'required' } });
    expect(ok.ok).toBe(true);
    const approved = validateManifest({ ...m, legal: { resale_approved: true } });
    expect(approved.ok).toBe(true);
  });

  it('rejects invalid JSON Schema in input_schema', () => {
    const m = base();
    (m.capabilities[0]!.input_schema as Record<string, unknown>).properties = {
      id: { type: 'not-a-type' },
    };
    const r = validateManifest(m);
    expect(r.ok).toBe(false);
  });

  it('YAML parser refuses custom tags', () => {
    expect(() => parseManifestYaml('a: !!js/function "function(){}"')).not.toThrow();
    const v = parseManifestYaml('a: !!js/function "function(){}"') as Record<string, unknown>;
    expect(typeof v.a).toBe('string');
  });
});
