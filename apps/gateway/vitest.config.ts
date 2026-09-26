import { vitestConfig } from '../../vitest.shared.ts';

export default vitestConfig({ setupFiles: ['./test/setup.ts'], testTimeout: 20_000, db: true });
