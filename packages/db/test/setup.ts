import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
for (const f of [resolve(root, '.env.test'), resolve(root, '.env')]) {
  if (existsSync(f)) process.loadEnvFile(f);
}
process.env.DATABASE_URL ??= 'postgresql://onemcp_app:onemcp_app@localhost:55432/onemcp';
process.env.DATABASE_ADMIN_URL ??= 'postgresql://onemcp:onemcp@localhost:55432/onemcp';
