/**
 * Money in micro-units (1 USD = 1_000_000 micros). Always bigint — never float (AGENTS.md §3).
 */
export type Micros = bigint;

export const MICROS_PER_USD = 1_000_000n;
const USD_RE = /^(-)?(\d+)(?:\.(\d{1,6}))?$/;

function parseUsd(value: string): Micros {
  const trimmed = value.trim().replace(/^\$/, '');
  const m = USD_RE.exec(trimmed);
  if (!m) throw new RangeError(`Invalid USD amount: "${value}" (max 6 decimals)`);
  const [, sign, whole = '0', frac = ''] = m;
  const micros = BigInt(whole) * MICROS_PER_USD + BigInt(frac.padEnd(6, '0'));
  return sign ? -micros : micros;
}

export const Money = {
  /** Parse a decimal USD string ("12.40", "$0.0004") or pass through micros. Numbers are rejected on purpose. */
  fromUsd(value: string | bigint): Micros {
    if (typeof value === 'bigint') return value * MICROS_PER_USD;
    return parseUsd(value);
  },

  fromMicros(value: bigint | string | number): Micros {
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) throw new RangeError('Micros must be a safe integer');
      return BigInt(value);
    }
    return BigInt(value);
  },

  /**
   * Format micros as USD. Keeps at least `minDecimals` decimals, trims trailing zeros beyond that,
   * never loses precision (up to 6 decimals).
   */
  toUsdString(micros: Micros, opts: { minDecimals?: number; symbol?: boolean } = {}): string {
    const minDecimals = opts.minDecimals ?? 2;
    const neg = micros < 0n;
    const abs = neg ? -micros : micros;
    const whole = abs / MICROS_PER_USD;
    let frac = (abs % MICROS_PER_USD).toString().padStart(6, '0');
    while (frac.length > minDecimals && frac.endsWith('0')) frac = frac.slice(0, -1);
    const body = frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
    return `${neg ? '-' : ''}${opts.symbol === false ? '' : '$'}${body}`;
  },

  /** amount * bps / 10_000, rounded up (we never under-charge by rounding). */
  bps(amount: Micros, bps: number | bigint): Micros {
    const b = BigInt(bps);
    if (amount === 0n || b === 0n) return 0n;
    const num = amount * b;
    const q = num / 10_000n;
    return num % 10_000n === 0n ? q : q + (num > 0n ? 1n : -1n);
  },

  sum(values: Iterable<Micros>): Micros {
    let total = 0n;
    for (const v of values) total += v;
    return total;
  },

  max(a: Micros, b: Micros): Micros {
    return a > b ? a : b;
  },

  min(a: Micros, b: Micros): Micros {
    return a < b ? a : b;
  },
} as const;
