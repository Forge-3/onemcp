import { describe, expect, it } from 'vitest';
import { SCRUBBED_QUERY_MAX, scrubQuery } from './scrub.js';

describe('scrubQuery (OMCP-1302)', () => {
  it('keeps the words that describe the need and lowercases them', () => {
    expect(scrubQuery('  Price of ETH in USD  ')).toBe('price of eth in usd');
    expect(scrubQuery('Jaka jest cena złota?')).toBe('jaka jest cena złota?');
    expect(scrubQuery('top 10 defi protocols in 2024')).toBe('top 10 defi protocols in 2024');
  });

  it.each([
    ['mail jan.kowalski+test@example.com about btc', 'mail <email> about btc'],
    ['docs at https://internal.example.com/a?token=abc', 'docs at <url>'],
    ['balance of 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', 'balance of <addr>'],
    ['balance of bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', 'balance of <addr>'],
    ['sol balance Vote111111111111111111111111111111111111111', 'sol balance <addr>'],
    ['tx 4f3a8c1e9b7d2a6f5e0c1b8a7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e', 'tx <addr>'],
    ['validate PL61109010140000071219812874 please', 'validate <iban> please'],
    ['user 3fa85f64-5717-4562-b3fc-2c963f66afa6 orders', 'user <id> orders'],
    ['call with omcp_live_ab12cd34_secretsecret1234 key', 'call with <token> key'],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc-def_ghi ok', 'jwt <token> ok'],
    ['nip 526-000-12-46 firmy', 'nip <num> firmy'],
    ['pesel 44051401359 osoby', 'pesel <num> osoby'],
    ['zadzwoń +48 123 456 789', 'zadzwoń <num>'],
  ])('removes identifiers: %s', (input, expected) => {
    expect(scrubQuery(input)).toBe(expected);
  });

  it('leaves small numbers and plain long words alone', () => {
    expect(scrubQuery('last 24 hours, top 100')).toBe('last 24 hours, top 100');
    expect(scrubQuery('internationalization of pricing')).toBe('internationalization of pricing');
  });

  it('never returns the original identifier anywhere', () => {
    const secrets = [
      'jan.kowalski@example.com',
      '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe',
      'PL61109010140000071219812874',
      '44051401359',
    ];
    const out = scrubQuery(`a ${secrets.join(' b ')} c`).toLowerCase();
    for (const s of secrets) expect(out).not.toContain(s.toLowerCase());
  });

  it('strips control characters and collapses whitespace', () => {
    expect(scrubQuery('a\u0000b\n\tc   d')).toBe('a b c d');
  });

  it('truncates without leaving half a placeholder at the cut', () => {
    const long = 'word '.repeat(60);
    expect(scrubQuery(long).length).toBeLessThanOrEqual(SCRUBBED_QUERY_MAX);
    const nearCut = `${'x'.repeat(SCRUBBED_QUERY_MAX - 3)} <email-like a@b.co>`;
    expect(scrubQuery(nearCut)).not.toMatch(/<[a-z]*$/);
  });

  it('is idempotent', () => {
    const once = scrubQuery('mail a@b.co price of 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe');
    expect(scrubQuery(once)).toBe(once);
  });
});
