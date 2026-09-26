import type { LoggerService } from '@nestjs/common';
import pino, { type Logger } from 'pino';

/** Never log secrets or payloads (AGENTS.md §3). */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'headers.authorization',
  '*.authorization',
  '*.apiKey',
  '*.api_key',
  '*.secret',
  '*.password',
  '*.token',
  '*.access_token',
  '*.refresh_token',
  '*.credential',
  '*.args',
  '*.body',
];

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { svc: 'gateway' },
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export class PinoNestLogger implements LoggerService {
  constructor(private readonly pino: Logger) {}
  log_(level: 'info' | 'warn' | 'error' | 'debug' | 'trace', message: unknown, ctx?: unknown) {
    this.pino[level]({ ctx }, typeof message === 'string' ? message : JSON.stringify(message));
  }
  log(message: unknown, ctx?: unknown) {
    this.log_('info', message, ctx);
  }
  error(message: unknown, _trace?: unknown, ctx?: unknown) {
    this.log_('error', message, ctx);
  }
  warn(message: unknown, ctx?: unknown) {
    this.log_('warn', message, ctx);
  }
  debug(message: unknown, ctx?: unknown) {
    this.log_('debug', message, ctx);
  }
  verbose(message: unknown, ctx?: unknown) {
    this.log_('trace', message, ctx);
  }
}
