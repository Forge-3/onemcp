/**
 * Dev/demo seed (idempotent). Creates: platform admin + demo user, two orgs (demo + acme, for the tenant
 * isolation demo), policies, a demo API key and a $25 prepaid top-up posted through the ledger.
 * The demo API key is printed and written to `.data/demo-api-key` (gitignored).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Money, generateApiKey, hashApiKeySecret, hashPassword, parseApiKey } from '@onemcp/shared';
import { createDb, withSystem } from './client.js';
import { postLedgerTx } from './ledger.js';

const root = resolve(import.meta.dirname, '../../..');
for (const f of ['.env']) if (existsSync(resolve(root, f))) process.loadEnvFile(resolve(root, f));

const pepper = process.env.API_KEY_PEPPER;
if (!pepper || pepper === 'change-me') {
  console.error('API_KEY_PEPPER must be set (see .env.example)');
  process.exit(1);
}

const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo1234';
const keyFile = resolve(root, '.data/demo-api-key');

function demoKey(): string {
  const fromEnv = process.env.DEMO_API_KEY;
  if (fromEnv && parseApiKey(fromEnv)) return fromEnv;
  if (existsSync(keyFile)) {
    const k = readFileSync(keyFile, 'utf8').trim();
    if (parseApiKey(k)) return k;
  }
  return generateApiKey('test').key;
}

async function main(): Promise<void> {
  const db = createDb();
  const key = demoKey();
  const parsed = parseApiKey(key)!;
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  await withSystem(db, 'seed', async (tx) => {
    const admin = await tx.user.upsert({
      where: { email: 'admin@onemcp.dev' },
      update: {},
      create: {
        email: 'admin@onemcp.dev',
        name: 'Platform Admin',
        passwordHash,
        isPlatformAdmin: true,
      },
    });
    const demoUser = await tx.user.upsert({
      where: { email: 'demo@onemcp.dev' },
      update: {},
      create: { email: 'demo@onemcp.dev', name: 'Demo User', passwordHash },
    });
    const acmeUser = await tx.user.upsert({
      where: { email: 'acme@onemcp.dev' },
      update: {},
      create: { email: 'acme@onemcp.dev', name: 'Acme User', passwordHash },
    });

    const demo = await tx.org.upsert({
      where: { slug: 'demo' },
      update: {},
      create: { name: 'Demo Bank S.A.', slug: 'demo', billingMode: 'prepaid' },
    });
    const acme = await tx.org.upsert({
      where: { slug: 'acme' },
      update: {},
      create: {
        name: 'Acme Analytics',
        slug: 'acme',
        billingMode: 'postpaid',
        creditLimitMicros: Money.fromUsd('100'),
      },
    });

    for (const [orgId, userId, role] of [
      [demo.id, demoUser.id, 'owner'],
      [demo.id, admin.id, 'admin'],
      [acme.id, acmeUser.id, 'owner'],
    ] as const) {
      await tx.membership.upsert({
        where: { orgId_userId: { orgId, userId } },
        update: {},
        create: { orgId, userId, role },
      });
    }

    await tx.policy.upsert({
      where: { orgId: demo.id },
      update: {},
      create: {
        orgId: demo.id,
        allow: [],
        deny: [],
        dailyLimitMicros: Money.fromUsd('5'),
        lowBalanceAlertMicros: Money.fromUsd('2'),
      },
    });
    await tx.policy.upsert({
      where: { orgId: acme.id },
      update: {},
      create: { orgId: acme.id, allow: [], deny: ['etherscan.*'] },
    });

    const existing = await tx.apiKey.findUnique({ where: { prefix: parsed.prefix } });
    if (!existing) {
      await tx.apiKey.create({
        data: {
          orgId: demo.id,
          name: 'Demo key',
          env: parsed.env,
          prefix: parsed.prefix,
          hash: hashApiKeySecret(pepper!, parsed.secret),
          scopes: ['*'],
          createdByUserId: demoUser.id,
        },
      });
    }

    await postLedgerTx(tx, {
      txKey: 'seed:topup:demo',
      kind: 'topup',
      orgId: demo.id,
      metadata: { source: 'seed' },
      lines: [
        { orgId: null, type: 'stripe_clearing', amount: -Money.fromUsd('25') },
        { orgId: demo.id, type: 'wallet', amount: Money.fromUsd('25') },
      ],
    });
  });

  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, `${key}\n`, { mode: 0o600 });
  await db.$disconnect();
  console.log('Seed OK.');
  console.log(`  Dashboard login: demo@onemcp.dev / ${DEMO_PASSWORD}  (admin: admin@onemcp.dev)`);
  console.log(`  Demo API key (org "demo", $25 prepaid): ${key}`);
  console.log(`  Saved to ${keyFile}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
