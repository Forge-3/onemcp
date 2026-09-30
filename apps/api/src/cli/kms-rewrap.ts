/**
 * Re-wraps stored credential keys with the configured KMS (OMCP-505). Use it to move from the local KEK to
 * Vault without downtime:
 *
 *   1. Deploy with KMS_PROVIDER=vault (+ VAULT_*) AND the old KMS_LOCAL_MASTER_KEY: new credentials go to Vault,
 *      old ones still decrypt.
 *   2. Run this tool (first with --dry-run). It is idempotent and safe to interrupt.
 *   3. When it reports no rows left on the old KEK, remove KMS_LOCAL_MASTER_KEY and redeploy.
 *
 *   docker compose -f deploy/compose.prod.yml exec api node apps/api/dist/cli/kms-rewrap.js [--dry-run]
 *
 * It prints counts and ids only, never keys or secrets.
 */
import { pathToFileURL } from 'node:url';
import { appendAudit, createDb, withSystem, type Db } from '@onemcp/db';
import {
  createKms,
  rewrapSecrets,
  type KmsProvider,
  type RewrapResult,
  type StoredWrappedKey,
} from '@onemcp/shared';

const BATCH = 500;

async function* credentials(db: Db, names?: string[]): AsyncGenerator<StoredWrappedKey> {
  let after: string | undefined;
  for (;;) {
    const page = await withSystem(db, 'kms rewrap: read credentials', (tx) =>
      tx.credential.findMany({
        ...(names ? { where: { name: { in: names } } } : {}),
        select: { id: true, kmsProvider: true, kmsKeyId: true, dekWrapped: true },
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      }),
    );
    if (page.length === 0) return;
    yield* page;
    after = page[page.length - 1]!.id;
  }
}

/** Re-wraps every stored credential key with `kms` (a `FallbackKms`: target first, old KEK as legacy). */
export async function rewrapCredentials(
  db: Db,
  kms: KmsProvider,
  /** `names` limits the run to credentials with these names (tests, or a staged migration). */
  opts: { dryRun?: boolean; names?: string[] } = {},
): Promise<RewrapResult> {
  const dryRun = opts.dryRun ?? false;
  const result = await rewrapSecrets({
    kms,
    rows: credentials(db, opts.names),
    dryRun,
    save: (id, next) =>
      withSystem(db, 'kms rewrap: save', async (tx) => {
        await tx.credential.update({
          where: { id },
          // Prisma wants a plain Uint8Array<ArrayBuffer>, not a pooled Buffer.
          data: { ...next, dekWrapped: new Uint8Array(next.dekWrapped) },
        });
      }),
  });
  if (!dryRun && result.rewrapped > 0)
    await withSystem(db, 'kms rewrap: audit', (tx) =>
      appendAudit(tx, {
        orgId: null,
        actor: 'system',
        action: 'kms.rewrapped',
        target: kms.keyId,
        payload: { rewrapped: result.rewrapped, failed: result.failed.length },
      }),
    );
  return result;
}

/** Includes enabled and pending TOTP factors; `userIds` scopes tests and staged migrations. */
export async function rewrapMfa(
  db: Db,
  kms: KmsProvider,
  opts: { dryRun?: boolean; userIds?: string[] } = {},
): Promise<RewrapResult> {
  const originalKeys = new Map<string, Uint8Array>();
  async function* rows(): AsyncGenerator<StoredWrappedKey> {
    let after: string | undefined;
    for (;;) {
      const page = await withSystem(db, 'kms rewrap: read mfa', (tx) =>
        tx.userMfa.findMany({
          ...(opts.userIds ? { where: { userId: { in: opts.userIds } } } : {}),
          select: { userId: true, kmsProvider: true, kmsKeyId: true, dekWrapped: true },
          orderBy: { userId: 'asc' },
          take: BATCH,
          ...(after ? { cursor: { userId: after }, skip: 1 } : {}),
        }),
      );
      if (!page.length) return;
      for (const row of page) {
        originalKeys.set(row.userId, row.dekWrapped);
        yield { ...row, id: row.userId };
        originalKeys.delete(row.userId);
      }
      after = page[page.length - 1]!.userId;
    }
  }
  const result = await rewrapSecrets({
    kms,
    rows: rows(),
    dryRun: opts.dryRun ?? false,
    save: (userId, next) =>
      withSystem(db, 'kms rewrap: save mfa', async (tx) => {
        const result = await tx.userMfa.updateMany({
          where: { userId, dekWrapped: new Uint8Array(originalKeys.get(userId)!) },
          data: { ...next, dekWrapped: new Uint8Array(next.dekWrapped) },
        });
        if (result.count !== 1) throw new Error('Factor changed during rewrap');
      }),
  });
  if (!opts.dryRun && result.rewrapped > 0)
    await withSystem(db, 'kms rewrap: audit mfa', (tx) =>
      appendAudit(tx, {
        orgId: null,
        actor: 'system',
        action: 'kms.mfa_rewrapped',
        target: kms.keyId,
        payload: { rewrapped: result.rewrapped, failed: result.failed.length },
      }),
    );
  return result;
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const kms = createKms(process.env);
  if (kms.name === 'local')
    throw new Error(
      'The target KMS is "local": nothing to migrate to. Set KMS_PROVIDER=vault (with the old local key as KMS_LOCAL_MASTER_KEY).',
    );
  const db = createDb({ url, max: 2 });
  try {
    const credentials = await rewrapCredentials(db, kms, { dryRun });
    const mfa = await rewrapMfa(db, kms, { dryRun });
    const result = { credentials, mfa };
    console.log(JSON.stringify({ target: `${kms.name}:${kms.keyId}`, dryRun, ...result }, null, 2));
    return credentials.failed.length || mfa.failed.length ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

// Run only as a script, never when a test imports `rewrapCredentials`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(`kms-rewrap: ${(e as Error).message}`);
      process.exit(2);
    },
  );
}
