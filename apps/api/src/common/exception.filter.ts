import {
  Catch,
  HttpException,
  Inject,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { LOGGER } from '../infra/tokens.js';

/** Global filter: `{ error: { code, message, correlation_id } }`, never a stack trace. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly log: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const req = ctx.getRequest<FastifyRequest>();
    const correlationId = String(req.id);
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const payload =
        typeof body === 'object' && body !== null && 'error' in body
          ? (body as { error: Record<string, unknown> })
          : {
              error: {
                code:
                  status === 404
                    ? 'NOT_FOUND'
                    : status === 401
                      ? 'UNAUTHENTICATED'
                      : status === 403
                        ? 'FORBIDDEN'
                        : 'BAD_REQUEST',
                message: exception.message,
              },
            };
      reply
        .status(status)
        .header('x-correlation-id', correlationId)
        .send({ error: { ...payload.error, correlation_id: correlationId } });
      return;
    }
    this.log.error({ err: exception, correlationId, url: req.url }, 'unhandled error');
    reply
      .status(500)
      .header('x-correlation-id', correlationId)
      .send({
        error: { code: 'INTERNAL', message: 'Internal error.', correlation_id: correlationId },
      });
  }
}
