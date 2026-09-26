import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

export interface BridgeOptions {
  url: string;
  apiKey: string;
  name?: string;
  version?: string;
}

/**
 * Local MCP server that forwards tools/list and tools/call to the remote onemcp gateway. No business
 * logic here — the gateway does search, billing and security.
 */
export async function createBridge(
  opts: BridgeOptions,
): Promise<{ server: Server; remote: Client }> {
  const remote = new Client({ name: opts.name ?? 'onemcp-cli', version: opts.version ?? '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(opts.url), {
    requestInit: {
      headers: { authorization: `Bearer ${opts.apiKey}`, 'user-agent': 'onemcp-cli/0.1.0' },
    },
  });
  await remote.connect(transport as unknown as Transport);
  const server = new Server(
    { name: 'onemcp', version: opts.version ?? '0.1.0' },
    {
      capabilities: { tools: {} },
      ...(remote.getInstructions() ? { instructions: remote.getInstructions()! } : {}),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => remote.listTools());
  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    try {
      return (await remote.callTool({
        name: req.params.name,
        arguments: req.params.arguments ?? {},
      })) as CallToolResult;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'bridge error';
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: {
                code: 'UNAVAILABLE',
                message: `onemcp gateway unreachable: ${message}`.slice(0, 200),
              },
            }),
          },
        ],
      };
    }
  });
  return { server, remote };
}
