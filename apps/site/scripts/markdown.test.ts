import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageToMarkdown } from './markdown';

const page = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8');

describe('pageToMarkdown', () => {
  const md = pageToMarkdown(page('en/index.html'), 'https://onemcp.org');

  it('starts with frontmatter from the meta tags', () => {
    expect(md).toMatch(
      /^---\ntitle: "onemcp · MCP gateway[^\n]*"\ndescription: "[^\n]+"\nurl: "https:\/\/onemcp.org\/en\/"\nlang: "en"\n---\n\n/,
    );
  });

  it('keeps one H1 on a single line', () => {
    expect(md.match(/^# /gm)).toHaveLength(1);
    expect(md).toContain('# One endpoint. Every data source for your agent.');
  });

  it('drops layout and decoration: nav, footer, scripts, svg, hidden infographics', () => {
    expect(md).not.toMatch(/<\/?[a-z][^>]*>/);
    expect(md).not.toContain('Skip to content');
    expect(md).not.toContain('chat plugin'); // aria-hidden router infographic
    expect(md).not.toContain('Stripe top-up'); // .feature-art mock
    expect(md).not.toContain('© 2026');
  });

  it('does not glue words from adjacent elements', () => {
    expect(md).toContain('**4** meta-tools instead of hundreds');
    expect(md).toContain('Claude Code Cursor Claude Desktop');
  });

  it('renders the comparison grid as a table with a header row', () => {
    expect(md).toMatch(/^\| Feature +\| OpenRouter · AI models +\| onemcp · data and tools +\|$/m);
  });

  it('turns code samples into clean fenced blocks', () => {
    expect(md).toContain('```\n{\n  "id": "coingecko.price.simple",');
    expect(md).toContain('claude mcp add --transport http onemcp');
  });

  it('makes links absolute', () => {
    expect(md).toContain('](https://onemcp.org/app/login)');
    expect(md).toContain('](https://onemcp.org/en/#catalog)');
    expect(md).not.toMatch(/\]\((\/|#)/);
  });

  it('works for the Polish page too', () => {
    const pl = pageToMarkdown(page('index.html'), 'https://onemcp.org');
    expect(pl).toContain('lang: "pl"');
    expect(pl).toMatch(/^\| Cecha /m);
  });
});
