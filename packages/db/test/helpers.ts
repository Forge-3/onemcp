import { randomUUID } from 'node:crypto';
import { createDb, withSystem, type Db } from '../src/index.js';

export function appDb(): Db {
  return createDb({ url: process.env.DATABASE_URL!, max: 4 });
}

export function adminDb(): Db {
  return createDb({ url: process.env.DATABASE_ADMIN_URL!, max: 2 });
}

export async function createOrg(db: Db, name = 'Test Org'): Promise<string> {
  const slug = `t-${randomUUID().slice(0, 12)}`;
  const org = await withSystem(db, 'test: create org', (tx) =>
    tx.org.create({ data: { name, slug } }),
  );
  return org.id;
}
