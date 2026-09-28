import { z } from 'zod';
import { decodeArgsText } from './agent-format.js';

/** Input DTOs of the four meta-tools (docs/meta-tools.md). Public contract `onemcp/v1`. */
export const SearchInput = z.object({
  query: z.string().min(1).max(500),
  limit: z.number().int().min(1).max(20).optional(),
  filters: z
    .object({
      providers: z.array(z.string().max(64)).max(20).optional(),
      max_cost_usd: z.number().min(0).optional(),
      free_only: z.boolean().optional(),
    })
    .optional(),
});
export type SearchInput = z.infer<typeof SearchInput>;

export const DescribeInput = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(5),
});
export type DescribeInput = z.infer<typeof DescribeInput>;

/** `args` as an object (JSON) or as text — JSON or TOON — that decodes to an object (OMCP-1006). */
const CallArgs = z
  .union([z.record(z.string(), z.unknown()), z.string().max(8000)])
  .transform((v, ctx) => {
    if (typeof v !== 'string') return v;
    const decoded = decodeArgsText(v);
    if (decoded) return decoded;
    ctx.addIssue({ code: 'custom', message: 'expected an object, or JSON/TOON text of an object' });
    return z.NEVER;
  });

export const CallInput = z.object({
  id: z.string().min(1).max(128),
  args: CallArgs.optional(),
  fields: z.array(z.string().min(1).max(200)).max(50).optional(),
  max_tokens: z.number().int().min(50).max(20_000).optional(),
  cursor: z.string().max(2000).nullable().optional(),
  idempotency_key: z.string().min(1).max(128).optional(),
  mode: z.enum(['proxy', 'handoff']).optional(),
});
export type CallInput = z.infer<typeof CallInput>;

export const BalanceInput = z.object({});

export interface SearchCard {
  id: string;
  summary: string;
  args: string;
  cost: string;
  latency?: string;
  status?: 'degraded';
}

export interface SearchOutput {
  results: SearchCard[];
  hint?: string;
}

export interface CallMeta {
  cost: string;
  cached: boolean;
  source: string;
  latency_ms: number;
  truncated: boolean;
  next_cursor: string | null;
}

export interface CallOutput {
  data: unknown;
  meta: CallMeta;
  untrusted: true;
}

export interface HandoffOutput {
  handoff: { url: string; token: string; expires_in_s: number; tool: string };
  untrusted: true;
}

export interface BalanceOutput {
  balance: string;
  mode: 'prepaid' | 'postpaid';
  today: string;
  month: string;
  limits?: { daily?: string; monthly?: string; credit?: string };
}

export const DEFAULT_MAX_TOKENS = 2000;
export const META_TOOL_NAMES = [
  'onemcp_search',
  'onemcp_describe',
  'onemcp_call',
  'onemcp_balance',
] as const;
