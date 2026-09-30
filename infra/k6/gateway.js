// k6 load test for the gateway SLOs (OMCP-902). Run against a stack:
//   k6 run -e ONEMCP_URL=http://localhost:4000/mcp -e ONEMCP_API_KEY=$(cat .data/demo-api-key) infra/k6/gateway.js
//
// Environment:
//   SCENARIOS  comma list of `search`, `call` (default both). CI runs `search` only: a call reaches a real
//              upstream and would make the gate depend on somebody else's uptime.
//   DURATION   per scenario, e.g. 30s (default 1m).
//   CAPABILITY capability id for the `call` scenario.
//
// SLOs (docs/architecture): search p95 < 50 ms, error rate < 1%, checks > 99%. The numbers are client
// observed, so they include the local HTTP round trip and MCP JSON-RPC framing (see `pnpm bench`).
import http from 'k6/http';
import { check } from 'k6';

const url = __ENV.ONEMCP_URL || 'http://localhost:4000/mcp';
const key = __ENV.ONEMCP_API_KEY;
const capability = __ENV.CAPABILITY || 'ethereum_rpc.block.latest';
const duration = __ENV.DURATION || '1m';
const enabled = (__ENV.SCENARIOS || 'search,call').split(',').map((s) => s.trim());

const all = {
  search: {
    executor: 'constant-arrival-rate',
    rate: 50,
    timeUnit: '1s',
    duration,
    preAllocatedVUs: 20,
    exec: 'search',
  },
  call: {
    executor: 'constant-arrival-rate',
    rate: 20,
    timeUnit: '1s',
    duration,
    preAllocatedVUs: 20,
    exec: 'call',
  },
};

const scenarios = Object.fromEntries(
  Object.entries(all).filter(([name]) => enabled.includes(name)),
);
if (Object.keys(scenarios).length === 0)
  throw new Error(`SCENARIOS selects nothing: ${__ENV.SCENARIOS}`);
if (!key) throw new Error('ONEMCP_API_KEY is required');

const thresholds = {
  checks: ['rate>0.99'],
  // A threshold on a scenario that does not run would pass vacuously; only declare what runs.
  ...(scenarios.search && {
    'http_req_duration{scenario:search}': ['p(95)<50'],
    'http_req_failed{scenario:search}': ['rate<0.01'],
  }),
  ...(scenarios.call && { 'http_req_failed{scenario:call}': ['rate<0.05'] }),
};

export const options = { scenarios, thresholds };

const headers = {
  authorization: `Bearer ${key}`,
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};
let id = 0;
const rpc = (name, args) =>
  http.post(
    url,
    JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
    { headers },
  );

export function search() {
  const r = rpc('onemcp_search', { query: 'ethereum gas price now' });
  check(r, { 'search 200': (x) => x.status === 200 && !x.json('result.isError') });
}

export function call() {
  const r = rpc('onemcp_call', { id: capability });
  check(r, { 'call 200': (x) => x.status === 200 });
}
