#!/usr/bin/env node
/** Start api (:4100), gateway (:4000) and the dashboard (:3000) with prefixed logs. Ctrl+C stops all. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const procs = [
  {
    name: 'api    ',
    color: 36,
    cmd: 'node',
    args: ['--enable-source-maps', 'apps/api/dist/main.js'],
  },
  {
    name: 'gateway',
    color: 35,
    cmd: 'node',
    args: ['--enable-source-maps', 'apps/gateway/dist/main.js'],
  },
  { name: 'web    ', color: 33, cmd: 'pnpm', args: ['--filter', '@onemcp/web', 'dev'] },
];
const children = procs.map((p) => {
  const child = spawn(p.cmd, p.args, {
    env: { ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn', FORCE_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `\x1b[${p.color}m${p.name}\x1b[0m │ `;
  const pipe = (s) =>
    s.on('data', (d) =>
      process.stdout.write(
        d
          .toString()
          .split('\n')
          .filter(Boolean)
          .map((l) => prefix + l)
          .join('\n') + '\n',
      ),
    );
  pipe(child.stdout);
  pipe(child.stderr);
  child.on('exit', (code) => console.log(`${prefix}exited (${code})`));
  return child;
});
const key = existsSync('.data/demo-api-key')
  ? readFileSync('.data/demo-api-key', 'utf8').trim()
  : '(run pnpm demo:setup)';
setTimeout(() => {
  console.log(`
┌──────────────────────────────────────────────────────────────────────────────┐
  onemcp demo
  Dashboard:  http://localhost:3000   (demo@onemcp.dev / demo1234, operator: admin@onemcp.dev)
  MCP:        http://localhost:4000/mcp
  API:        http://localhost:4100
  Demo key:   ${key}
  Claude Code: claude mcp add --transport http onemcp http://localhost:4000/mcp --header "Authorization: Bearer ${key}"
└──────────────────────────────────────────────────────────────────────────────┘`);
}, 4000);
const stop = () => {
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
