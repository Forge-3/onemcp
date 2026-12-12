import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, startStack, type Stack } from './helpers.js';

/** Fake Anthropic Messages API: 1st call → tool_use(onemcp_balance), 2nd → final text. */
let fake: Server;
const requests: { model: string; tools: { name: string }[]; messages: unknown[] }[] = [];
let stack: Stack;

beforeAll(async () => {
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      const r = JSON.parse(body);
      requests.push(r);
      const first = requests.length % 2 === 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `msg_${requests.length}`,
          type: 'message',
          role: 'assistant',
          model: r.model,
          content: first
            ? [{ type: 'tool_use', id: 'tu_1', name: 'onemcp_balance', input: {} }]
            : [{ type: 'text', text: 'Balance: $5.00. Sources: onemcp · cost $0' }],
          stop_reason: first ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  stack = await startStack({
    BILLING_DEMO_TOPUP: 'true',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
  });
});
afterAll(async () => {
  await stack?.close();
  fake.closeAllConnections();
  await new Promise<void>((r) => fake.close(() => r()));
});

describe('dashboard agent demo', () => {
  it('runs a tool loop through the gateway as the signed-in org', async () => {
    const s = await http(stack.apiUrl, 'POST', '/v1/auth/signup', {
      email: `agent-${Date.now()}@test.dev`,
      password: 'password123',
      orgName: 'Agent Co',
    });
    await http(stack.apiUrl, 'POST', '/v1/billing/topups', { amountUsd: '5' }, s.body.token);
    expect(
      (await http(stack.apiUrl, 'GET', '/v1/playground/agent', undefined, s.body.token)).body,
    ).toEqual({ enabled: true, model: 'claude-opus-5' });
    const r = await http(
      stack.apiUrl,
      'POST',
      '/v1/playground/agent',
      { question: 'Jakie mam saldo?' },
      s.body.token,
    );
    expect(r.status).toBe(201);
    expect(r.body.answer).toMatch(/Balance/);
    expect(r.body.steps).toHaveLength(1);
    expect(r.body.steps[0]).toMatchObject({
      tool: 'onemcp_balance',
      isError: false,
      output: { balance: '$5.00' },
    });
    expect(requests[0]!.tools.map((t) => t.name).sort()).toEqual([
      'onemcp_balance',
      'onemcp_call',
      'onemcp_describe',
      'onemcp_search',
    ]);
    expect(requests[0]!.model).toBe('claude-opus-5');
    expect(JSON.stringify(requests[1]!.messages)).toContain('tool_result');
  });
});
