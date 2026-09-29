import { vitestConfig } from '../../vitest.shared.ts';

// hookTimeout: e2e suites start api + gateway and drain the shared event stream in beforeAll; under a full
// `pnpm test` other packages emit into the same stream and database concurrently.
export default vitestConfig({
  setupFiles: ['./test/setup.ts'],
  testTimeout: 60_000,
  hookTimeout: 90_000,
  db: true,
});
