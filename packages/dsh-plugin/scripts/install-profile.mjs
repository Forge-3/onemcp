#!/usr/bin/env node
/**
 * Install the `onemcp` dsh profile: copies profile/ into $DSH_HOME/profiles/onemcp (default ~/.dsh) and
 * links this plugin into it. Then: `npx @deepseek-ai/dsh@0.1.5-rc.3 web --profile onemcp`.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
const profileDir = join(home, 'profiles', 'onemcp');
mkdirSync(profileDir, { recursive: true });
for (const f of ['package.json', 'cordis.patch.yml']) {
  const target = join(profileDir, f);
  if (f === 'package.json' && existsSync(target)) continue; // keep installed deps
  copyFileSync(join(pluginDir, 'profile', f), target);
}
const dsh = process.env.DSH_BIN ?? 'npx';
const args =
  dsh === 'npx'
    ? [
        '-y',
        '@deepseek-ai/dsh@0.1.5-rc.3',
        'plugin',
        '--profile',
        'onemcp',
        'add',
        `link:${pluginDir}`,
      ]
    : ['plugin', '--profile', 'onemcp', 'add', `link:${pluginDir}`];
execFileSync(dsh, args, { stdio: 'inherit' });
console.log(
  `\nProfile installed in ${profileDir}.\nRun:\n  export ONEMCP_API_KEY=omcp_live_...   # dashboard → API keys\n  export ONEMCP_URL=http://localhost:4000/mcp\n  export DEEPSEEK_API_KEY=...          # model provider for dsh\n  npx @deepseek-ai/dsh@0.1.5-rc.3 web --profile onemcp`,
);
