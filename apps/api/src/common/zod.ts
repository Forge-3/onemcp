import type { z } from 'zod';
import { ApiError } from './http-error.js';

/** Parse a request DTO with zod; the first issue becomes a concise 400. */
export function parseBody<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new ApiError(
      'BAD_REQUEST',
      `Invalid "${i.path.join('.') || 'body'}": ${i.message}`,
      r.error.issues.slice(0, 5).map((x) => ({ path: x.path.join('.'), message: x.message })),
    );
  }
  return r.data;
}
