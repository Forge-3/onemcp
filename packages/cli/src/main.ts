#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { createBridge } from './bridge.js';

const url = process.env.ONEMCP_URL ?? 'http://localhost:4000/mcp';
const apiKey = process.env.ONEMCP_API_KEY;

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stderr.write(
    'Usage: ONEMCP_API_KEY=omcp_live_... [ONEMCP_URL=https://…/mcp] npx @onemcp/cli\n',
  );
  process.exit(0);
}
if (!apiKey) {
  process.stderr.write('onemcp: set ONEMCP_API_KEY (create one in the dashboard → API keys)\n');
  process.exit(1);
}

try {
  const { server } = await createBridge({ url, apiKey });
  await server.connect(new StdioServerTransport() as unknown as Transport);
  process.stderr.write(`onemcp bridge ready → ${url}\n`);
} catch (e) {
  // stdout is the MCP channel: diagnostics go to stderr only, never the key.
  process.stderr.write(`onemcp: cannot connect to ${url}: ${(e as Error).message}\n`);
  process.exit(1);
}
