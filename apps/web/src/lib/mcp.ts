/** Minimal browser MCP client for the stateless gateway (JSON-RPC over Streamable HTTP, JSON responses). */
import { GATEWAY_URL, post } from './api';

let cached: { token: string; exp: number } | null = null;
let seq = 1;

async function token(): Promise<string> {
  if (cached && cached.exp > Date.now() + 30_000) return cached.token;
  const r = await post<{ token: string; expiresIn: number }>('/v1/playground/token');
  cached = { token: r.token, exp: Date.now() + r.expiresIn * 1000 };
  return r.token;
}

export interface ToolResult {
  isError: boolean;
  body: unknown;
  ms: number;
  bytes: number;
}

export async function rpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const res = await fetch(`${GATEWAY_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await token()}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      // The playground parses results; agents get the TOON default (docs/meta-tools.md).
      'x-onemcp-format': 'json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: seq++, method, params }),
  });
  const data = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (data.error) throw new Error(data.error.message);
  return data.result;
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const t0 = performance.now();
  const r = (await rpc('tools/call', { name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  const text = r.content[0]?.text ?? 'null';
  return {
    isError: !!r.isError,
    body: JSON.parse(text),
    ms: Math.round(performance.now() - t0),
    bytes: text.length,
  };
}

export async function listTools(): Promise<
  { name: string; description: string; inputSchema: unknown }[]
> {
  const r = (await rpc('tools/list')) as {
    tools: { name: string; description: string; inputSchema: unknown }[];
  };
  return r.tools;
}

/** ~4 chars per token — same heuristic the gateway uses. */
export const tokens = (s: string | number) => Math.ceil((typeof s === 'number' ? s : s.length) / 4);
