/** Error codes are a public contract (docs/meta-tools.md). */
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'INVALID_ARGS',
  'INSUFFICIENT_FUNDS',
  'BUDGET_EXCEEDED',
  'RATE_LIMITED',
  'UPSTREAM_ERROR',
  'UPSTREAM_TIMEOUT',
  'UNAVAILABLE',
  'INTERNAL',
] as const;

export type OnemcpErrorCode = (typeof ERROR_CODES)[number];

/** Codes for which a reservation is released and nothing is charged. */
export const NON_BILLABLE_CODES: ReadonlySet<OnemcpErrorCode> = new Set([
  'UPSTREAM_ERROR',
  'UPSTREAM_TIMEOUT',
  'UNAVAILABLE',
  'INTERNAL',
]);

const HTTP_STATUS: Record<OnemcpErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_ARGS: 400,
  INSUFFICIENT_FUNDS: 402,
  BUDGET_EXCEEDED: 402,
  RATE_LIMITED: 429,
  UPSTREAM_ERROR: 502,
  UPSTREAM_TIMEOUT: 504,
  UNAVAILABLE: 503,
  INTERNAL: 500,
};

export interface OnemcpErrorBody {
  error: {
    code: OnemcpErrorCode;
    message: string;
    retry_after_s?: number;
    correlation_id?: string;
  };
}

/**
 * The only error type returned to agents. Message: max one sentence, no secrets, no stack traces.
 */
export class OnemcpError extends Error {
  readonly code: OnemcpErrorCode;
  readonly retryAfterS: number | undefined;
  correlationId: string | undefined;

  constructor(
    code: OnemcpErrorCode,
    message: string,
    opts: { retryAfterS?: number; correlationId?: string; cause?: unknown } = {},
  ) {
    super(sanitizeMessage(message), opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'OnemcpError';
    this.code = code;
    this.retryAfterS = opts.retryAfterS;
    this.correlationId = opts.correlationId;
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code];
  }

  toJSON(): OnemcpErrorBody {
    const error: OnemcpErrorBody['error'] = { code: this.code, message: this.message };
    if (this.retryAfterS !== undefined) error.retry_after_s = this.retryAfterS;
    if (this.correlationId !== undefined) error.correlation_id = this.correlationId;
    return { error };
  }

  static is(e: unknown): e is OnemcpError {
    return e instanceof OnemcpError;
  }

  /** Wrap any unknown error as INTERNAL without leaking its message. */
  static from(e: unknown, correlationId?: string): OnemcpError {
    if (e instanceof OnemcpError) {
      if (correlationId && !e.correlationId) e.correlationId = correlationId;
      return e;
    }
    return new OnemcpError('INTERNAL', 'Internal error.', {
      ...(correlationId ? { correlationId } : {}),
      cause: e,
    });
  }
}

const SECRETISH =
  /(omcp_(live|test)_[A-Za-z0-9_]+|sk_(live|test)_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|Bearer\s+\S+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;

/** Keep error messages short (1 sentence, ≤ 200 chars) and scrub anything that looks like a secret. */
export function sanitizeMessage(message: string): string {
  let m = message.replace(SECRETISH, '[redacted]').replace(/\s+/g, ' ').trim();
  if (m.length > 200) m = `${m.slice(0, 197)}...`;
  return m;
}
