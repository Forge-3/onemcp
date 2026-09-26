import swc from 'unplugin-swc';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

/** Shared Vitest config: SWC for decorator metadata (NestJS DI), source condition for workspace packages. */
export function vitestConfig(opts: { setupFiles?: string[]; testTimeout?: number } = {}) {
  return defineConfig({
    plugins: [swc.vite({ module: { type: 'es6' } })],
    resolve: { conditions: ['@onemcp/source', ...defaultClientConditions] },
    ssr: { resolve: { conditions: ['@onemcp/source', ...defaultServerConditions] } },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      setupFiles: opts.setupFiles ?? [],
      testTimeout: opts.testTimeout ?? 15_000,
      hookTimeout: 30_000,
      pool: 'forks',
    },
  });
}
