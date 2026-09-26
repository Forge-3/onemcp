/**
 * OMCP-209 / ARCHITECTURE §5: gateway overhead on `onemcp_call` (auth → validate → rate limit → reserve →
 * upstream → shape → capture → usage) with a zero-latency local upstream. Run: `pnpm bench`.
 * Target: p95 < 15 ms (paid call, cache miss), p95 < 5 ms extra for cache hits, search p95 < 50 ms.
 */
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestOrg,
  mockManifest,
  newDb,
  publishTestManifest,
  randomSlug,
  resetTestCatalog,
  startMockUpstream,
  type MockUpstream,
} from './helpers.js';

const db = newDb();
let app: NestFastifyApplication;
let upstream: MockUpstream;
let url: string;
let key: string;
const slug = randomSlug('mock');
let seq = 0;

async function rpc(method: string, params: unknown): Promise<{ ms: number; body: string }> {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  });
  const body = await res.text();
  return { ms: performance.now() - t0, body };
}

const pct = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;

beforeAll(async () => {
  upstream = await startMockUpstream();
  Object.assign(process.env, {
    EGRESS_ALLOW_HTTP: 'true',
    EGRESS_ALLOW_PRIVATE: `localhost:${upstream.port}`,
    EMBEDDINGS_PROVIDER: 'hash',
    GATEWAY_ORG_RPS: '100000',
    GATEWAY_KEY_RPS: '100000',
  });
  await resetTestCatalog(db);
  await publishTestManifest(db, mockManifest(slug, upstream.port));
  key = (await createTestOrg(db, process.env.API_KEY_PEPPER!, { topupMicros: 1_000_000_000n })).key;
  const { createGatewayApp } = await import('../src/bootstrap.js');
  app = await createGatewayApp();
  await app.listen(0, '127.0.0.1');
  url = `${(await app.getUrl()).replace('[::1]', '127.0.0.1')}/mcp`;
});
afterAll(async () => {
  await app?.close();
  await upstream?.close();
  await db.$disconnect();
});

describe('gateway overhead benchmark', () => {
  it('meets latency targets', async () => {
    const N = Number(process.env.BENCH_N ?? 300);
    const measure = async (method: string, params: unknown) => {
      for (let i = 0; i < 20; i++) await rpc(method, params); // warm-up
      const xs: number[] = [];
      for (let i = 0; i < N; i++) xs.push((await rpc(method, params)).ms);
      return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), p99: pct(xs, 0.99) };
    };
    const baseline = await measure('tools/list', {});
    const paid = await measure('tools/call', {
      name: 'onemcp_call',
      arguments: { id: `${slug}.rpc.block` },
    });
    const cached = await measure('tools/call', {
      name: 'onemcp_call',
      arguments: { id: `${slug}.price.simple`, args: { ids: 'ethereum' } },
    });
    const search = await measure('tools/call', {
      name: 'onemcp_search',
      arguments: { query: 'ethereum gas price now' },
    });
    const fmt = (r: { p50: number; p95: number; p99: number }) =>
      `p50 ${r.p50.toFixed(2)} ms · p95 ${r.p95.toFixed(2)} ms · p99 ${r.p99.toFixed(2)} ms`;
    console.log(`\n  N=${N} (client-observed, includes local HTTP round trip and MCP JSON-RPC)`);
    console.log(`  tools/list (transport+auth baseline): ${fmt(baseline)}`);
    console.log(`  onemcp_call paid, cache miss:        ${fmt(paid)}`);
    console.log(`  onemcp_call cache hit:               ${fmt(cached)}`);
    console.log(`  onemcp_search:                       ${fmt(search)}\n`);
    expect(paid.p95).toBeLessThan(15);
    expect(cached.p95 - baseline.p95).toBeLessThan(5);
    expect(search.p95).toBeLessThan(50);
  }, 120_000);
});
