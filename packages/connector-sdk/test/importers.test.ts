import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importHar, importOpenApi } from '../src/index.js';

describe('import-openapi (OMCP-104)', () => {
  const spec = JSON.parse(
    readFileSync(join(import.meta.dirname, 'fixtures/coingecko-openapi.json'), 'utf8'),
  );
  const r = importOpenApi(spec, { provider: 'coingecko_pro', providerName: 'CoinGecko Pro' });

  it('produces a valid manifest', () => {
    expect(r.issues).toEqual([]);
  });

  it('maps operations, params, $refs and auth', () => {
    const caps = r.manifest.capabilities as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test introspection
    const ids = caps.map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'coingecko_pro.simple.price',
        'coingecko_pro.coins.list',
        'coingecko_pro.coins.markets',
        'coingecko_pro.coins.id_market_chart',
      ]),
    );
    expect(ids.some((i) => i.includes('ignored_post'))).toBe(false);
    const chart = caps.find((c) => c.id === 'coingecko_pro.coins.id_market_chart')!;
    expect(chart.request.path).toBe('/coins/{{args.id}}/market_chart');
    expect(chart.input_schema.required).toEqual(
      expect.arrayContaining(['id', 'vs_currency', 'days']),
    );
    expect(chart.input_schema.properties.vs_currency.default).toBe('usd');
    const price = caps.find((c) => c.id === 'coingecko_pro.simple.price')!;
    expect(price.input_schema.properties['x_cg_pro_api_key']).toBeUndefined();
    expect(price.response.output_hint).toContain('<key>');
    expect(r.manifest.auth).toMatchObject({ type: 'header', name: 'x-cg-pro-api-key' });
    // recursive $ref (Coin.parent) does not blow up
    expect(caps.find((c) => c.id === 'coingecko_pro.coins.list')!.response.output_hint).toContain(
      'id',
    );
  });

  it('rejects Swagger 2', () => {
    expect(() => importOpenApi({ swagger: '2.0' }, { provider: 'x_y' })).toThrow(/OpenAPI 3/);
  });
});

describe('import-har (OMCP-702)', () => {
  const har = {
    log: {
      entries: [
        {
          request: {
            method: 'GET',
            url: 'https://data.example.test/api/stations/123/readings?from=2024-01-01&apikey=SECRET1',
            headers: [],
          },
          response: {
            status: 200,
            content: { mimeType: 'application/json', text: '{"items":[{"t":1,"v":2}]}' },
          },
        },
        {
          request: {
            method: 'GET',
            url: 'https://data.example.test/api/stations/456/readings?from=2024-02-01&apikey=SECRET1',
            headers: [],
          },
          response: {
            status: 200,
            content: { mimeType: 'application/json', text: '{"items":[]}' },
          },
        },
        {
          request: { method: 'GET', url: 'https://data.example.test/app.js', headers: [] },
          response: { status: 200, content: { mimeType: 'application/javascript', text: '' } },
        },
      ],
    },
  };
  it('builds a draft manifest without copying secrets', () => {
    const r = importHar(har, { provider: 'example' });
    expect(r.issues).toEqual([]);
    expect(r.yaml).not.toContain('SECRET1');
    expect(r.manifest.auth).toMatchObject({ type: 'query', name: 'apikey', byok: 'required' });
    const caps = r.manifest.capabilities as Array<{
      request: { path: string; query: Record<string, string> };
    }>;
    expect(caps).toHaveLength(1);
    expect(caps[0]!.request.path).toBe('/api/stations/{{args.id}}/readings');
    expect(caps[0]!.request.query).toEqual({ from: '{{args.from}}' });
  });
});
