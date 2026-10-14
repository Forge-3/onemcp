import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/**
 * Layout skeleton of a page: tag names with their class and data-* attributes, in document order.
 * Copy, links and anchors may differ between languages; the structure must not.
 */
function skeleton(html: string): string[] {
  const body = html.slice(html.indexOf('<body'));
  return [...body.matchAll(/<([a-z0-9-]+)((?:\s[^>]*)?)>/g)].map(([, tag, attrs = '']) => {
    const keep = [...attrs.matchAll(/\s(class|data-[a-z-]+|role)="([^"]*)"/g)]
      .map(([, k, v]) => `${k}=${v}`)
      .join(' ');
    return `${tag} ${keep}`.trim();
  });
}

/** In-page anchors (href="#x") and the ids they must point at. */
function anchors(html: string): { hrefs: string[]; ids: Set<string> } {
  return {
    hrefs: [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1] ?? ''),
    ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] ?? '')),
  };
}

const pages = { pl: read('index.html'), en: read('en/index.html') };

describe('site languages', () => {
  it('keeps the English page structurally identical to the Polish one', () => {
    expect(skeleton(pages.en)).toEqual(skeleton(pages.pl));
  });

  it.each(Object.entries(pages))('%s: every in-page link has a target', (_, html) => {
    const { hrefs, ids } = anchors(html);
    expect(hrefs.filter((h) => !ids.has(h))).toEqual([]);
  });

  it.each(Object.entries(pages))('%s: declares both languages via hreflang', (_, html) => {
    expect(html).toContain('hreflang="pl" href="https://onemcp.org/"');
    expect(html).toContain('hreflang="en" href="https://onemcp.org/en/"');
  });

  it('sets lang, canonical and locale per page', () => {
    expect(pages.pl).toContain('<html lang="pl">');
    expect(pages.pl).toContain('<link rel="canonical" href="https://onemcp.org/" />');
    expect(pages.en).toContain('<html lang="en">');
    expect(pages.en).toContain('<link rel="canonical" href="https://onemcp.org/en/" />');
    expect(pages.en).toContain('<meta property="og:locale" content="en_US" />');
  });

  it('has no Polish diacritics left on the English page outside the language switch', () => {
    const text = pages.en.replace(/<a [^>]*class="nav-lang"[^>]*>.*?<\/a>/, '');
    expect(text).not.toMatch(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/);
  });
});
