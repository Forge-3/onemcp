import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBridge } from '../src/bridge.js';

let http: HttpServer;
let url: string;
const seenAuth: string[] = [];

beforeAll(async () => {
  http = createServer(async (req, res) => {
    seenAuth.push(String(req.headers.authorization));
    if (req.headers.authorization !== 'Bearer omcp_test_key') {
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const s = new Server(
      { name: 'fake-gateway', version: '1' },
      { capabilities: { tools: {} }, instructions: 'use search first' },
    );
    s.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: 'onemcp_search', description: 'find', inputSchema: { type: 'object' } }],
    }));
    s.setRequestHandler(CallToolRequestSchema, async (r) => ({
      content: [{ type: 'text', text: JSON.stringify({ echo: r.params.arguments }) }],
    }));
    const t = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    } as never);
    await s.connect(t as unknown as Transport);
    await t.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
});
afterAll(
  () =>
    new Promise<void>((r) => {
      http.close(() => r());
      http.closeAllConnections();
    }),
);

describe('stdio bridge (OMCP-305)', () => {
  it('forwards tools/list and tools/call with the API key', async () => {
    const { server } = await createBridge({ url, apiKey: 'omcp_test_key' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a as unknown as Transport);
    const client = new Client({ name: 'desktop', version: '1' });
    await client.connect(b as unknown as Transport);
    expect(client.getInstructions()).toBe('use search first');
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['onemcp_search']);
    const r = (await client.callTool({ name: 'onemcp_search', arguments: { query: 'eth' } })) as {
      content: { text: string }[];
    };
    expect(JSON.parse(r.content[0]!.text)).toEqual({ echo: { query: 'eth' } });
    expect(seenAuth.every((h) => h === 'Bearer omcp_test_key')).toBe(true);
  });

  it('fails fast with a wrong key', async () => {
    await expect(createBridge({ url, apiKey: 'wrong' })).rejects.toThrow();
  });
});
