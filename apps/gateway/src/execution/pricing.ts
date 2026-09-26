import { selectPath, type Pricing } from '@onemcp/connector-sdk';
import { Money } from '@onemcp/shared';

export type CredentialMode = 'platform' | 'byok' | 'none';

export interface Price {
  total: bigint;
  upstream: bigint;
  markup: bigint;
  fee: bigint;
}

const ESTIMATE_UNITS = 100n;

/** Units for `per_unit` pricing: a number, or the length of an array, at `field` (JSONPath-lite). */
export function countUnits(data: unknown, field: string): bigint {
  const v = selectPath(data, field);
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return BigInt(Math.floor(v));
  if (Array.isArray(v)) return BigInt(v.length);
  return 0n;
}

/**
 * Price of one call. BYOK → no upstream cost/markup (only the platform fee). `units` = null → estimate
 * (per-unit part assumed at ESTIMATE_UNITS).
 */
export function priceCall(
  p: Pricing,
  mode: CredentialMode,
  units: bigint | null,
  cached = false,
): Price {
  const fee = BigInt(p.platform_fee_micros);
  if (mode === 'byok' || cached) return { total: fee, upstream: 0n, markup: 0n, fee };
  let upstream = BigInt(p.upstream_per_call_micros);
  if (p.per_unit) upstream += BigInt(p.per_unit.micros) * (units ?? ESTIMATE_UNITS);
  const markup = Money.bps(upstream, p.markup_bps);
  return { total: upstream + markup + fee, upstream, markup, fee };
}

export function formatCost(micros: bigint): string {
  return micros === 0n ? 'free' : Money.toUsdString(micros, { minDecimals: 0 });
}
