import { describe, expect, it } from 'vitest';
import {
  buildRequest,
  project,
  RequestBuildError,
  selectPath,
  validateManifest,
  type ConnectorManifest,
} from '../src/index.js';

function manifest(extra: Record<string, unknown> = {}): ConnectorManifest {
  const r = validateManifest({
    schema: 'onemcp/connector@1',
    provider: { slug: 'acme', name: 'Acme' },
    adapter: 'http-manifest',
    base_url: 'https://api.acme.test/v1',
    egress: { allow_hosts: ['api.acme.test'] },
    legal: { resale_approved: false },
    capabilities: [
      {
        id: 'acme.items.get',
        title: 'Get item',
        summary: 'Get an item by id with options.',
        request: {
          method: 'GET',
          path: '/items/{{args.id}}/detail',
          query: { q: '{{args.q}}', fixed: 'yes', combo: 'x-{{args.q}}' },
          headers: { 'x-trace': '{{args.trace}}' },
        },
        input_schema: {
          type: 'object',
          properties: { id: { type: 'string' }, q: { type: 'string' }, trace: { type: 'string' } },
        },
      },
      {
        id: 'acme.rpc.call',
        title: 'RPC',
        summary: 'JSON-RPC call with params.',
        request: {
          method: 'POST',
          path: '/',
          body: { method: 'x', params: ['{{args.addr}}', 'latest'], opts: '{{args.opts}}' },
        },
        input_schema: {
          type: 'object',
          properties: { addr: { type: 'string' }, opts: { type: 'object' } },
        },
      },
    ],
    ...extra,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.manifest;
}

describe('buildRequest (OMCP-204)', () => {
  it('renders path/query/header and omits missing optional args', () => {
    const m = manifest();
    const r = buildRequest(m, m.capabilities[0]!, { id: 'a b', q: 'hello&x=1' }, null);
    expect(r.url.pathname).toBe('/v1/items/a%20b/detail');
    expect(r.url.searchParams.get('q')).toBe('hello&x=1');
    expect(r.url.searchParams.get('fixed')).toBe('yes');
    expect(r.headers['x-trace']).toBeUndefined();
    const r2 = buildRequest(m, m.capabilities[0]!, { id: '1' }, null);
    expect(r2.url.searchParams.has('q')).toBe(false);
  });

  it('blocks path traversal and CRLF header injection', () => {
    const m = manifest();
    expect(() => buildRequest(m, m.capabilities[0]!, { id: '..' }, null)).toThrow(
      RequestBuildError,
    );
    expect(() => buildRequest(m, m.capabilities[0]!, { id: '../admin' }, null)).toThrow(
      RequestBuildError,
    );
    expect(() =>
      buildRequest(m, m.capabilities[0]!, { id: '1', trace: 'a\r\nX-Evil: 1' }, null),
    ).toThrow(/CR\/LF/);
  });

  it('substitutes raw JSON values in bodies', () => {
    const m = manifest();
    const r = buildRequest(m, m.capabilities[1]!, { addr: '0xabc', opts: { deep: [1, 2] } }, null);
    expect(JSON.parse(r.body!)).toEqual({
      method: 'x',
      params: ['0xabc', 'latest'],
      opts: { deep: [1, 2] },
    });
    expect(r.headers['content-type']).toBe('application/json');
  });

  it('applies auth (query, header, bearer) and never puts secrets elsewhere', () => {
    const q = manifest({
      auth: { type: 'query', name: 'apikey', credential: 'acme', byok: 'allowed' },
    });
    const r = buildRequest(q, q.capabilities[0]!, { id: '1' }, { secret: 'S3CR3T', mode: 'byok' });
    expect(r.url.searchParams.get('apikey')).toBe('S3CR3T');
    const h = manifest({
      auth: { type: 'header', name: 'X-Key', credential: 'acme', byok: 'allowed' },
    });
    expect(
      buildRequest(h, h.capabilities[0]!, { id: '1' }, { secret: 'k', mode: 'platform' }).headers[
        'x-key'
      ],
    ).toBe('k');
    const b = manifest({ auth: { type: 'bearer', credential: 'acme', byok: 'allowed' } });
    expect(
      buildRequest(b, b.capabilities[0]!, { id: '1' }, { secret: 't', mode: 'platform' }).headers
        .authorization,
    ).toBe('Bearer t');
    expect(() => buildRequest(b, b.capabilities[0]!, { id: '1' }, null)).toThrow(
      /Missing credential/,
    );
    expect(() =>
      buildRequest(h, h.capabilities[0]!, { id: '1' }, { secret: 'a\nb', mode: 'byok' }),
    ).toThrow();
  });

  it('keeps the host fixed even with hostile args', () => {
    const m = manifest();
    const r = buildRequest(m, m.capabilities[0]!, { id: '@evil.test' }, null);
    expect(r.url.hostname).toBe('api.acme.test');
  });

  it('sets the pagination parameter', () => {
    const m = manifest();
    const cap = {
      ...m.capabilities[0]!,
      pagination: { style: 'page' as const, param: 'page', start: 1 },
    };
    expect(buildRequest(m, cap, { id: '1' }, null, { value: 3 }).url.searchParams.get('page')).toBe(
      '3',
    );
  });
});

describe('JSONPath-lite (OMCP-206)', () => {
  const data = {
    a: {
      b: 1,
      c: [
        { n: 'x', v: 1 },
        { n: 'y', v: 2 },
      ],
    },
    'odd key': 5,
  };
  it('selects', () => {
    expect(selectPath(data, '$')).toBe(data);
    expect(selectPath(data, '$.a.b')).toBe(1);
    expect(selectPath(data, 'a.c[1].n')).toBe('y');
    expect(selectPath(data, '$.a.c[*].v')).toEqual([1, 2]);
    expect(selectPath(data, "$['odd key']")).toBe(5);
    expect(selectPath(data, '$.missing.x')).toBeUndefined();
    expect(selectPath({ __proto__: { polluted: 1 } }, '$.polluted')).toBeUndefined();
  });
  it('projects keeping structure', () => {
    expect(project(data, ['a.b', 'a.c[*].n'])).toEqual({
      a: { b: 1, c: [{ n: 'x' }, { n: 'y' }] },
    });
    expect(project({ ethereum: { usd: 1, eur: 2 } }, ['ethereum.usd'])).toEqual({
      ethereum: { usd: 1 },
    });
    expect(project(data, ['nope'])).toBeNull();
  });
});
