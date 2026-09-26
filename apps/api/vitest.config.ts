import { vitestConfig } from '../../vitest.shared.ts';

export default vitestConfig({ setupFiles: ['./test/setup.ts'], testTimeout: 60_000, db: true });
