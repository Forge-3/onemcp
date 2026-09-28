import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { LOGGER } from './infra/tokens.js';
import { CONFIG, type GatewayConfig } from './config/config.js';
import { PinoNestLogger } from './infra/logger.js';
import type { Logger } from 'pino';

const CORRELATION_RE = /^[A-Za-z0-9._-]{8,64}$/;

/** Build the gateway app (used by main and by e2e tests). */
export async function createGatewayApp(): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    logger: false,
    trustProxy: true,
    bodyLimit: 1_048_576,
    genReqId: (req: { headers: Record<string, string | string[] | undefined> }) => {
      const h = req.headers['x-correlation-id'];
      return typeof h === 'string' && CORRELATION_RE.test(h) ? h : randomUUID();
    },
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  });
  const log = app.get<Logger>(LOGGER);
  app.useLogger(new PinoNestLogger(log));
  const cfg = app.get<GatewayConfig>(CONFIG);
  const origins = new Set([
    new URL(cfg.WEB_PUBLIC_URL).origin,
    ...cfg.GATEWAY_CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ]);
  // Browser MCP clients (dashboard playground): fail-closed allowlist, bearer tokens only (no cookies).
  await app.register(cors as never, {
    origin: (origin: string | undefined, cb: (e: Error | null, ok: boolean) => void) =>
      cb(null, !origin || origins.has(origin)),
    methods: ['GET', 'POST', 'DELETE'],
    allowedHeaders: [
      'authorization',
      'content-type',
      'accept',
      'mcp-protocol-version',
      'mcp-session-id',
      'last-event-id',
      'x-correlation-id',
      'x-onemcp-format',
    ],
    exposedHeaders: ['mcp-session-id', 'x-correlation-id', 'www-authenticate'],
    maxAge: 600,
  });
  const fastify = app.getHttpAdapter().getInstance();
  fastify.addHook('onResponse', (req, reply, done) => {
    if (req.url !== '/healthz' && req.url !== '/metrics') {
      log.info(
        {
          correlationId: req.id,
          method: req.method,
          url: req.url.split('?')[0],
          status: reply.statusCode,
          ms: Math.round(reply.elapsedTime),
        },
        'request',
      );
    }
    done();
  });
  app.enableShutdownHooks();
  return app;
}
