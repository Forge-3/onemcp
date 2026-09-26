import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Load the repo-root .env (walks up from cwd) — dev convenience for CLI commands. */
export function loadRootEnv(): void {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const f = resolve(dir, '.env');
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml')) && existsSync(f)) {
      process.loadEnvFile(f);
      return;
    }
    dir = dirname(dir);
  }
}
