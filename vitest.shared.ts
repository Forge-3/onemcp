import swc from 'unplugin-swc';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

/** Shared Vitest config: SWC for decorator metadata (NestJS DI), source condition for workspace packages. */
export function vitestConfig(
  opts: { setupFiles?: string[]; testTimeout?: number; hookTimeout?: number; db?: boolean } = {},
) {
  return defineConfig({
    plugins: [swc.vite({ module: { type: 'es6' } })],
    resolve: { conditions: ['@onemcp/source', ...defaultClientConditions] },
    ssr: {
      resolve: {
        conditions: ['@onemcp/source', ...defaultServerConditions.filter((c) => c !== 'module')],
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      setupFiles: opts.setupFiles ?? [],
      globalSetup: opts.db ? [new URL('./test/db-global-setup.ts', import.meta.url).pathname] : [],
      testTimeout: opts.testTimeout ?? 15_000,
      hookTimeout: opts.hookTimeout ?? 30_000,
      pool: 'forks',
      // DB-backed suites share one test database (catalog, streams): run files sequentially.
      fileParallelism: !opts.db,
    },
  });
}
