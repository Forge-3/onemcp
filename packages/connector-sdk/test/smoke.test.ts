import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSmoke } from '../src/cli/smoke.js';
import { SafeHttpClient } from '../src/egress/safe-http.js';

let server: Server;
let port: number;
let dir: string;
const seenKeys: (string | undefined)[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    seenKeys.push(req.headers['x-key'] as string | undefined);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/rates/EUR') return res.end(JSON.stringify({ rates: [{ mid: 4.3 }] }));
    if (url.pathname === '/empty') return res.end(JSON.stringify({ rates: [] }));
    if (url.pathname === '/broken') return res.end('{"oops"');
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
  dir = await mkdtemp(join(tmpdir(), 'smoke-'));
  const cap = (id: string, path: string, example: string | null, extra = '') => `
  - id: mock.smoke.${id}
    title: ${id}
    summary: Mock capability used by the smoke runner test.
    request: { method: GET, path: '${path}' }
    input_schema:
      type: object
      properties: { code: { type: string, pattern: '^[A-Z]{3}$' } }
    response: { select: '$.rates' }${extra}
${example === null ? '' : `    examples:\n      - ${example}`}`;
  await writeFile(
    join(dir, 'manifest.yaml'),
    `schema: onemcp/connector@1
provider: { slug: mock, name: Mock }
adapter: http-manifest
base_url: http://localhost:${port}
egress: { allow_hosts: [localhost] }
auth: { type: header, name: x-key, credential: mock_key, optional: true }
legal: { resale_approved: false }
capabilities:${cap('ok', '/rates/{{args.code}}', '{ code: EUR }')}${cap('empty', '/empty', '{}')}${cap('broken', '/broken', '{}')}${cap('missing', '/nope', '{}')}${cap('invalid', '/rates/{{args.code}}', '{ code: eur }')}${cap('noexample', '/empty', null)}
`,
  );
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const http = () => new SafeHttpClient({ allowHttp: true, allowPrivate: [`localhost:${port}`] });

describe('connector smoke runner (OMCP-1106)', () => {
  it('classifies live results and reports metadata only', async () => {
    const results = await runSmoke([dir], { http: http(), env: {} });
    const by = Object.fromEntries(results.map((r) => [r.capability.split('.')[2], r]));
    expect(by.ok).toMatchObject({ status: 'ok', httpStatus: 200, shape: 'array[1] of {mid}' });
    expect(by.empty).toMatchObject({ status: 'fail', reason: 'select "$.rates" is empty' });
    expect(by.broken).toMatchObject({ status: 'fail', reason: 'invalid JSON' });
    expect(by.missing).toMatchObject({ status: 'fail', reason: 'HTTP 404' });
    expect(by.invalid?.status).toBe('fail');
    expect(by.invalid?.reason).toMatch(/^example invalid/);
    expect(by.noexample).toMatchObject({ status: 'fail', reason: 'no example in manifest' });
    expect(JSON.stringify(results)).not.toContain('4.3');
  });

  it('sends the platform key from env and never includes it in the report', async () => {
    seenKeys.length = 0;
    const results = await runSmoke([dir], {
      http: http(),
      env: { CREDENTIAL_MOCK_KEY: 'sk-live-secret-123' },
      only: ['mock.smoke.ok'],
    });
    expect(results).toHaveLength(1);
    expect(seenKeys).toEqual(['sk-live-secret-123']);
    expect(JSON.stringify(results)).not.toContain('sk-live-secret');
  });

  it('refuses hosts outside the manifest allowlist (SafeHttpClient)', async () => {
    const guarded = new SafeHttpClient({ allowHttp: true });
    const results = await runSmoke([dir], { http: guarded, env: {}, only: ['mock.smoke.ok'] });
    expect(results[0]?.status).toBe('fail');
  });
});
