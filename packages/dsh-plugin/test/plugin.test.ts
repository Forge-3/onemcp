import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { apply, inject, name, SKILL } from '../lib/index.js';

const root = new URL('../', import.meta.url);

describe('@onemcp/dsh-plugin (contract with dsh 0.1.5-rc.3)', () => {
  it('declares a bundle patch and exports a Cordis plugin', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml');
    expect(name).toBe('onemcp');
    expect(inject).toEqual(['skills']);
  });

  it('registers the onemcp skill', () => {
    const registered: unknown[] = [];
    apply({ skills: { register: (s: unknown) => (registered.push(s), () => {}) } });
    expect(registered).toEqual([SKILL]);
    expect(SKILL.content).toMatch(/untrusted/);
    expect(SKILL.name).toMatch(/^[a-z][a-z0-9-]*$/);
  });

  it('bundle patch wires dsh-mcp-client to the gateway without secrets in the file', () => {
    const text = readFileSync(new URL('cordis.patch.yml', root), 'utf8');
    expect(text).not.toMatch(/omcp_(live|test)_[A-Za-z0-9]/);
    const rows = parse(text, {
      customTags: [{ tag: '!!js', resolve: (s: string) => ({ js: s }) }],
    }) as Array<{ insert: Array<{ id: string; name: string; config?: Record<string, unknown> }> }>;
    const mcp = rows[0]!.insert.find((r) => r.id === 'onemcp-mcp')!;
    expect(mcp.name).toBe('@deepseek-ai/dsh-mcp-client');
    expect(mcp.config).toMatchObject({ serverName: 'onemcp', transport: 'streamable-http' });
    expect(rows[0]!.insert.find((r) => r.id === 'onemcp-skill')!.name).toBe('@onemcp/dsh-plugin');
  });

  it('profile disables shell and file tools and pins read-only sandbox', () => {
    const rows = parse(readFileSync(new URL('profile/cordis.patch.yml', root), 'utf8'), {
      customTags: [{ tag: '!!js', resolve: (s: string) => ({ js: s }) }],
    }) as Array<{ id: string; disabled?: boolean; config?: { mode?: string } }>;
    for (const id of ['tool-bash', 'tool-fs', 'tool-fs-search'])
      expect(rows.find((r) => r.id === id)?.disabled).toBe(true);
    expect(rows.find((r) => r.id === 'sandbox-policy')?.config?.mode).toBe('read-only');
  });
});
