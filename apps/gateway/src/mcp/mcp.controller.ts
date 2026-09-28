import { Controller, Delete, Get, Header, Inject, Post, Req, Res } from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import {
  AGENT_FORMAT_HEADER,
  encodeForAgent,
  OnemcpError,
  parseAgentFormat,
  type AgentFormat,
} from '@onemcp/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { AuthService, type AuthResult } from '../auth/auth.service.js';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { LOGGER, REDIS } from '../infra/tokens.js';
import { MetricsService } from '../observability/metrics.js';
import { MetaToolsService } from './meta-tools.service.js';
import { SERVER_INSTRUCTIONS, TOOL_DEFINITIONS } from './tool-definitions.js';

const AUTH_FAIL_LIMIT = 30;

/** Streamable HTTP MCP endpoint, stateless (a fresh protocol server per request; no sticky sessions). */
@Controller()
export class McpController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MetaToolsService) private readonly tools: MetaToolsService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  /** RFC 9728 Protected Resource Metadata (MCP authorization). */
  @Get('.well-known/oauth-protected-resource')
  @Header('cache-control', 'public, max-age=300')
  protectedResource() {
    return {
      resource: this.auth.resource,
      authorization_servers: [this.cfg.AUTH_ISSUER ?? this.cfg.API_PUBLIC_URL],
      bearer_methods_supported: ['header'],
      scopes_supported: ['search', 'describe', 'call', 'balance'],
      resource_name: 'onemcp',
      resource_documentation: 'https://github.com/forge-3/onemcp',
    };
  }

  @Get('.well-known/oauth-protected-resource/mcp')
  protectedResourceForPath() {
    return this.protectedResource();
  }

  private createServer(auth: AuthResult, format: AgentFormat): Server {
    const server = new Server(
      { name: 'onemcp', version: '0.1.0' },
      { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: TOOL_DEFINITIONS as unknown as never[],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
      const name = req.params.name;
      try {
        const result = await this.tools.dispatch(auth, name, req.params.arguments, format);
        this.metrics.calls.inc({ tool: name, code: 'ok' });
        return { content: [{ type: 'text', text: encodeForAgent(result, format) }] };
      } catch (e) {
        const err = OnemcpError.from(e, auth.ctx.correlationId);
        this.metrics.calls.inc({ tool: name, code: err.code });
        if (err.code === 'INTERNAL')
          this.log.error(
            { err: (e as Error).stack ?? e, correlationId: auth.ctx.correlationId, tool: name },
            'tool failed',
          );
        else
          this.log.info(
            { code: err.code, tool: name, correlationId: auth.ctx.correlationId },
            'tool error',
          );
        return { content: [{ type: 'text', text: JSON.stringify(err.toJSON()) }], isError: true };
      }
    });
    return server;
  }

  private async unauthorized(reply: FastifyReply, err: OnemcpError, ip: string): Promise<void> {
    const k = `omcp:authfail:${ip}`;
    await this.redis.multi().incr(k).expire(k, 60).exec();
    reply
      .status(401)
      .header('www-authenticate', `Bearer resource_metadata="${this.auth.resourceMetadataUrl}"`)
      .send(err.toJSON());
  }

  @Post('mcp')
  async post(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const correlationId = String(req.id);
    reply.header('x-correlation-id', correlationId);
    const failures = Number((await this.redis.get(`omcp:authfail:${req.ip}`)) ?? 0);
    if (failures >= AUTH_FAIL_LIMIT) {
      reply
        .status(429)
        .header('retry-after', '60')
        .send(
          new OnemcpError('RATE_LIMITED', 'Too many failed authentication attempts.', {
            retryAfterS: 60,
          }).toJSON(),
        );
      return;
    }
    let auth: AuthResult;
    const endAuth = this.metrics.stage.startTimer({ stage: 'auth', tool: 'mcp' });
    try {
      auth = await this.auth.authenticate(req.headers.authorization, correlationId);
    } catch (e) {
      endAuth();
      return this.unauthorized(reply, OnemcpError.from(e, correlationId), req.ip);
    }
    endAuth();

    // Header wins over `?format=` (the query form is for clients that cannot set headers).
    const format = parseAgentFormat(
      req.headers[AGENT_FORMAT_HEADER] ??
        (req.query as Record<string, unknown> | undefined)?.format,
    );
    const server = this.createServer(auth, format);
    // Stateless mode requires an explicit `sessionIdGenerator: undefined` (SDK types predate exactOptionalPropertyTypes).
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
    // Headers set by hooks (CORS, correlation id) live on the Fastify reply; carry them over before hijacking.
    for (const [k, v] of Object.entries(reply.getHeaders()))
      if (v !== undefined) reply.raw.setHeader(k, v as string);
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport as unknown as Transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (e) {
      this.log.error({ err: e, correlationId }, 'mcp transport error');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify(
            new OnemcpError('INTERNAL', 'Internal error.', { correlationId }).toJSON(),
          ),
        );
      }
    }
  }

  /** Stateless server: no SSE stream / session to resume or delete. */
  @Get('mcp')
  get(@Res() reply: FastifyReply): void {
    this.other(reply);
  }

  @Delete('mcp')
  other(@Res() reply: FastifyReply): void {
    reply
      .status(405)
      .header('allow', 'POST')
      .send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  }
}
