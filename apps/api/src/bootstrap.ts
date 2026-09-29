import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Logger } from 'pino';
import { AppModule } from './app.module.js';
import { CONFIG, type ApiConfig } from './config/config.js';
import { allowedOrigins, CLIENT_HEADER, CSRF_HEADER } from './identity/session-cookie.js';
import { PinoNestLogger } from './infra/logger.js';
import { LOGGER } from './infra/tokens.js';

const CORRELATION_RE = /^[A-Za-z0-9._-]{8,64}$/;

export async function createApiApp(): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    logger: false,
    trustProxy: true,
    bodyLimit: 6 * 1024 * 1024,
    genReqId: (req: { headers: Record<string, string | string[] | undefined> }) => {
      const h = req.headers['x-correlation-id'];
      return typeof h === 'string' && CORRELATION_RE.test(h) ? h : randomUUID();
    },
  });
  const fastify = adapter.getInstance();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    { bufferLogs: true, rawBody: true } /* raw body: Stripe signature verification */,
  );
  const cfg = app.get<ApiConfig>(CONFIG);
  const log = app.get<Logger>(LOGGER);
  app.useLogger(new PinoNestLogger(log));

  await app.register(helmet as never, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  // CORS fail-closed: only the dashboard origin (+ explicit extras). Credentials carry the
  // httpOnly session cookie; the CSRF header forces a preflight that other origins fail.
  const origins = allowedOrigins(cfg);
  await app.register(cors as never, {
    origin: (origin: string | undefined, cb: (e: Error | null, ok: boolean) => void) =>
      cb(null, !origin || origins.has(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'authorization',
      'content-type',
      'x-correlation-id',
      CSRF_HEADER,
      CLIENT_HEADER,
    ],
    exposedHeaders: ['x-correlation-id'],
    maxAge: 600,
  });
  fastify.addHook('onResponse', (req, reply, done) => {
    if (req.url !== '/healthz')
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
    done();
  });
  app.enableShutdownHooks();
  return app;
}
