// k6 load test for the gateway SLOs (OMCP-902). Run against a stack with a mock or real upstream:
//   k6 run -e ONEMCP_URL=http://localhost:4000/mcp -e ONEMCP_API_KEY=$(cat .data/demo-api-key) infra/k6/gateway.js
import http from 'k6/http';
import { check } from 'k6';

const url = __ENV.ONEMCP_URL || 'http://localhost:4000/mcp';
const key = __ENV.ONEMCP_API_KEY;
const capability = __ENV.CAPABILITY || 'ethereum_rpc.block.latest';

export const options = {
  scenarios: {
    search: {
      executor: 'constant-arrival-rate',
      rate: 50,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 20,
      exec: 'search',
    },
    call: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 20,
      exec: 'call',
    },
  },
  thresholds: {
    'http_req_duration{scenario:search}': ['p(95)<50'],
    'http_req_failed{scenario:search}': ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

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
