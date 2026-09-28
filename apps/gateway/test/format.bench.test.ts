/**
 * OMCP-1006 / ADR 0011: size of real meta-tool results in candidate output formats.
 * Fixtures are real gateway results (recorded with `x-onemcp-format: json`) in test/fixtures/agent-format.
 *
 * - Always: offline token counts (o200k_base via gpt-tokenizer — a proxy, not Claude's tokenizer) and a
 *   regression guard that onemcp's TOON output (tabularized, JSON fallback) is never larger than minified JSON.
 * - `toon-raw` is the reference encoder on the untouched value, for comparison.
 * - `pnpm bench:format` prints the table; with ANTHROPIC_API_KEY set it adds exact Claude counts from
 *   `messages.countTokens` (a delta against an empty-payload baseline, so the message overhead cancels out).
 */
import { readdirSync, readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { encodeForAgent } from '@onemcp/shared';
import { encode as encodeToon } from '@toon-format/toon';
import { countTokens } from 'gpt-tokenizer';
import { describe, expect, it } from 'vitest';
import { stringify as toYaml } from 'yaml';

const DIR = new URL('./fixtures/agent-format/', import.meta.url);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => ({
    name: f.replace(/\.json$/, ''),
    value: JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as unknown,
  }));

const FORMATS: Record<string, (v: unknown) => string> = {
  'json-min': (v) => encodeForAgent(v, 'json'),
  'json-pretty': (v) => JSON.stringify(v, null, 2),
  yaml: (v) => toYaml(v, { lineWidth: 0 }),
  'toon-raw': (v) => encodeToon(v),
  'toon (onemcp)': (v) => encodeForAgent(v, 'toon'),
};
const NAMES = Object.keys(FORMATS);

async function claudeCounter(): Promise<((text: string) => Promise<number>) | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic();
  const count = async (text: string) =>
    (
      await client.messages.countTokens({
        model: 'claude-opus-5',
        messages: [{ role: 'user', content: text }],
      })
    ).input_tokens;
  const base = await count('.');
  return async (text) => (await count(text)) - base;
}

describe('agent output format benchmark (OMCP-1006)', () => {
  it('has real fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(10);
  });

  it('onemcp TOON output: ≥15% fewer tokens overall, never >3% worse per payload (o200k proxy)', () => {
    let json = 0;
    let toon = 0;
    for (const f of fixtures) {
      const j = countTokens(FORMATS['json-min']!(f.value));
      const t = countTokens(FORMATS['toon (onemcp)']!(f.value));
      expect(t, f.name).toBeLessThanOrEqual(Math.ceil(j * 1.03));
      json += j;
      toon += t;
    }
    expect(toon).toBeLessThanOrEqual(json * 0.85);
  });

  it.runIf(process.env.BENCH_FORMAT === '1')(
    'prints the comparison table',
    async () => {
      const claude = await claudeCounter();
      const unit = claude ? 'Claude tokens (count_tokens)' : 'tokens (o200k proxy)';
      const totals = Object.fromEntries(NAMES.map((n) => [n, 0]));
      const rows: string[] = [];
      for (const f of fixtures) {
        const cells: number[] = [];
        for (const n of NAMES) {
          const text = FORMATS[n]!(f.value);
          const t = claude ? await claude(text) : countTokens(text);
          totals[n]! += t;
          cells.push(t);
        }
        const base = cells[0]!;
        rows.push(`| ${f.name} | ${cells.map((c) => `${c} (${pct(c, base)})`).join(' | ')} |`);
      }
      const base = totals['json-min']!;
      console.log(
        [
          `\nUnit: ${unit}; % vs json-min.\n`,
          `| payload | ${NAMES.join(' | ')} |`,
          `|---|${NAMES.map(() => '---:').join('|')}|`,
          ...rows,
          `| **total** | ${NAMES.map((n) => `**${totals[n]} (${pct(totals[n]!, base)})**`).join(' | ')} |`,
        ].join('\n'),
      );
    },
    120_000,
  );
});

function pct(v: number, base: number): string {
  const d = Math.round(((v - base) / base) * 100);
  return d === 0 ? '±0%' : `${d > 0 ? '+' : ''}${d}%`;
}
