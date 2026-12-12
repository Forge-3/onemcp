// Builds the landing page and the console (under /app/) into one dist/ and deploys the Worker.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const site = join(import.meta.dirname, '..');
const web = join(site, '../web');
const run = (cmd, args, cwd, env = {}) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });

run('pnpm', ['exec', 'vite', 'build'], site);
run('pnpm', ['exec', 'vite', 'build', '--outDir', join(site, 'dist/app'), '--emptyOutDir'], web, {
  WEB_BASE: '/app/',
  WEB_PUBLIC_URL: process.env.WEB_PUBLIC_URL ?? 'https://onemcp.org',
});
// The console's public/ duplicates brand files already at the site root; config.js comes from the Worker.
rmSync(join(site, 'dist/config.js'), { force: true });
rmSync(join(site, 'dist/app/config.js'), { force: true });
run('pnpm', ['exec', 'wrangler', 'deploy', ...process.argv.slice(2)], site);
