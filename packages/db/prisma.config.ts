import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

for (const f of ['../../.env', '.env']) if (existsSync(f)) process.loadEnvFile(f);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'node dist/seed.js' },
  datasource: {
    // Migrations run as the schema owner; the apps connect as the non-owner role (RLS applies).
    url:
      process.env.DATABASE_ADMIN_URL ??
      process.env.DATABASE_URL ??
      'postgresql://onemcp:onemcp@localhost:55432/onemcp',
  },
});
