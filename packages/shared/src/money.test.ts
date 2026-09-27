import { describe, expect, it } from 'vitest';
import { Money } from './money.js';

describe('Money', () => {
  it('parses USD strings without floats', () => {
    expect(Money.fromUsd('12.40')).toBe(12_400_000n);
    expect(Money.fromUsd('$0.0004')).toBe(400n);
    expect(Money.fromUsd('0.000001')).toBe(1n);
    expect(Money.fromUsd('-3')).toBe(-3_000_000n);
    expect(Money.fromUsd(5n)).toBe(5_000_000n);
  });

  it('rejects too many decimals and garbage', () => {
    expect(() => Money.fromUsd('0.0000001')).toThrow(RangeError);
    expect(() => Money.fromUsd('abc')).toThrow(RangeError);
    expect(() => Money.fromUsd('1e3')).toThrow(RangeError);
  });

  it('formats micros', () => {
    expect(Money.toUsdString(12_400_000n)).toBe('$12.40');
    expect(Money.toUsdString(400n)).toBe('$0.0004');
    expect(Money.toUsdString(0n)).toBe('$0.00');
    expect(Money.toUsdString(-1_500_000n)).toBe('-$1.50');
    expect(Money.toUsdString(195n, { minDecimals: 0 })).toBe('$0.000195');
  });

  it('round-trips', () => {
    for (const s of ['0.01', '1.234567', '999999.5', '0.000001']) {
      expect(Money.fromUsd(Money.toUsdString(Money.fromUsd(s)))).toBe(Money.fromUsd(s));
    }
  });

  it('applies basis points rounding up', () => {
    expect(Money.bps(150n, 3000)).toBe(45n);
    expect(Money.bps(1n, 3000)).toBe(1n);
    expect(Money.bps(0n, 3000)).toBe(0n);
    expect(Money.bps(10_000n, 1)).toBe(1n);
    expect(Money.bps(10_001n, 1)).toBe(2n);
  });

  it('rejects unsafe numbers', () => {
    expect(() => Money.fromMicros(0.5)).toThrow(RangeError);
    expect(Money.fromMicros(42)).toBe(42n);
    expect(Money.sum([1n, 2n, 3n])).toBe(6n);
  });
});
