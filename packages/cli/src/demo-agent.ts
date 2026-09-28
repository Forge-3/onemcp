#!/usr/bin/env node
/**
 * Scripted agent (OMCP-209 acceptance): answers "What is the ETH price in USD and the latest Ethereum
 * block?" using ONLY onemcp meta-tools (search → call), and prints the trace with sizes and costs.
 *   ONEMCP_API_KEY=... [ONEMCP_URL=...] node packages/cli/dist/demo-agent.js
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

const url = process.env.ONEMCP_URL ?? 'http://localhost:4000/mcp';
const key = process.env.ONEMCP_API_KEY;
if (!key) {
  console.error('Set ONEMCP_API_KEY (e.g. export ONEMCP_API_KEY=$(cat .data/demo-api-key))');
  process.exit(1);
}

type Json = Record<string, unknown>;
const client = new Client({ name: 'onemcp-demo-agent', version: '0.1.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    // This scripted agent parses results itself, so it asks for JSON (LLM agents get the TOON default).
    requestInit: { headers: { authorization: `Bearer ${key}`, 'x-onemcp-format': 'json' } },
  }) as unknown as Transport,
);

let totalTokens = 0;
async function tool(name: string, args: Json): Promise<Json> {
  const t0 = performance.now();
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  const text = r.content[0]?.text ?? '{}';
  const tokens = Math.ceil(text.length / 4);
  totalTokens += tokens;
  console.log(
    `  → ${name}(${JSON.stringify(args)})  ${Math.round(performance.now() - t0)} ms, ~${tokens} tok${r.isError ? '  ✘' : ''}`,
  );
  const body = JSON.parse(text) as Json;
  if (r.isError) throw new Error(JSON.stringify(body));
  return body;
}

const question = 'Jaka jest cena ETH w USD i ostatni blok Ethereum?';
console.log(`\n🧑 ${question}\n`);
const { tools } = await client.listTools();
const toolTokens = Math.ceil(JSON.stringify(tools).length / 4);
console.log(
  `🔧 tools/list: ${tools.map((t) => t.name).join(', ')} (~${toolTokens} tok in context)\n`,
);

const plan: { need: string; prefer: string[]; args: Json; fields?: string[] }[] = [
  {
    need: 'ETH price in USD',
    prefer: ['coingecko.price.simple', 'defillama.coins.price'],
    args: { ids: 'ethereum', vs_currencies: 'usd' },
    fields: ['ethereum.usd'],
  },
  { need: 'latest ethereum block number', prefer: ['ethereum_rpc.block.latest'], args: {} },
];
const answers: { id: string; data: unknown; cost: string; source: string }[] = [];
for (const step of plan) {
  const search = await tool('onemcp_search', { query: step.need, limit: 3 });
  const ids = (search.results as { id: string }[]).map((c) => c.id);
  const id = step.prefer.find((p) => ids.includes(p)) ?? ids[0];
  if (!id) throw new Error(`nothing found for ${step.need}`);
  const res = await tool('onemcp_call', {
    id,
    args: step.args,
    ...(step.fields ? { fields: step.fields } : {}),
    max_tokens: 300,
  });
  const meta = res.meta as { cost: string; source: string };
  answers.push({ id, data: res.data, cost: meta.cost, source: meta.source });
}
const balance = await tool('onemcp_balance', {});

const price = (answers[0]?.data as { ethereum?: { usd?: number } } | undefined)?.ethereum?.usd;
const blockHex = answers[1]?.data;
const block =
  typeof blockHex === 'string' && blockHex.startsWith('0x')
    ? Number.parseInt(blockHex, 16)
    : blockHex;
console.log(
  `\n🤖 ETH kosztuje ${price !== undefined ? `$${price.toLocaleString('en-US')}` : '(brak danych)'}; ostatni blok Ethereum to #${String(block)}.`,
);
console.log(
  `   Źródła: ${answers.map((a) => `${a.source} (${a.cost})`).join(', ')} · saldo ${String(balance.balance)}`,
);
console.log(`   Kontekst: ~${toolTokens} tok narzędzi + ~${totalTokens} tok odpowiedzi.\n`);
await client.close();
