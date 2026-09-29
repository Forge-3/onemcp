/**
 * Production bootstrap (OMCP-1104): the first platform admin and their organization, without any demo
 * data. Idempotent: re-running keeps the existing password unless `--reset-password` is given.
 *
 *   node packages/db/dist/bootstrap.js --email ops@example.com --org "Example Sp. z o.o."
 *   ONEMCP_ADMIN_PASSWORD=… node packages/db/dist/bootstrap.js …   # otherwise a password is generated
 *
 * A generated password is printed once to the terminal (run it interactively, e.g. `docker compose run
 * --rm`), never logged elsewhere.
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { hashPassword } from '@onemcp/shared';
import { appendAudit } from './audit.js';
import { createDb, withSystem, type Db } from './client.js';

export interface BootstrapInput {
  email: string;
  orgName: string;
  orgSlug?: string;
  /** Plain password; omit to keep an existing one (or to have one generated for a new user). */
  password?: string;
  resetPassword?: boolean;
}

export interface BootstrapResult {
  userId: string;
  orgId: string;
  createdUser: boolean;
  createdOrg: boolean;
  /** Set only when this run generated the password. */
  generatedPassword?: string;
}

export function orgSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'org'
  );
}

const MIN_PASSWORD = 12;

export async function bootstrapPlatform(db: Db, input: BootstrapInput): Promise<BootstrapResult> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('invalid --email');
  if (input.orgName.trim().length < 2) throw new Error('--org must be at least 2 characters');
  if (input.password !== undefined && input.password.length < MIN_PASSWORD) {
    throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
  }
  const slug = input.orgSlug ?? orgSlug(input.orgName);

  return withSystem(db, 'bootstrap: first platform admin and org', async (tx) => {
    const existing = await tx.user.findUnique({ where: { email } });
    // New users always get a password; existing ones only with --reset-password.
    const changePassword = !existing || input.resetPassword === true;
    let generatedPassword: string | undefined;
    let password = input.password;
    if (changePassword && password === undefined) {
      generatedPassword = randomBytes(18).toString('base64url');
      password = generatedPassword;
    }
    const passwordHash = changePassword ? await hashPassword(password!) : undefined;

    const user = existing
      ? await tx.user.update({
          where: { id: existing.id },
          data: { isPlatformAdmin: true, ...(passwordHash ? { passwordHash } : {}) },
        })
      : await tx.user.create({
          data: {
            email,
            name: 'Platform Admin',
            passwordHash: passwordHash!,
            isPlatformAdmin: true,
          },
        });

    const existingOrg = await tx.org.findUnique({ where: { slug } });
    const org =
      existingOrg ?? (await tx.org.create({ data: { name: input.orgName.trim(), slug } }));
    await tx.membership.upsert({
      where: { orgId_userId: { orgId: org.id, userId: user.id } },
      update: {},
      create: { orgId: org.id, userId: user.id, role: 'owner' },
    });
    if (!(await tx.policy.findFirst({ where: { orgId: org.id } }))) {
      await tx.policy.create({ data: { orgId: org.id, allow: [], deny: [] } });
    }
    await appendAudit(tx, {
      orgId: org.id,
      actor: 'bootstrap',
      action: 'platform.bootstrap',
      target: user.id,
      payload: {
        createdUser: !existing,
        createdOrg: !existingOrg,
        passwordChanged: changePassword && Boolean(existing),
      },
    });
    return {
      userId: user.id,
      orgId: org.id,
      createdUser: !existing,
      createdOrg: !existingOrg,
      ...(generatedPassword ? { generatedPassword } : {}),
    };
  });
}

async function cli(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      org: { type: 'string' },
      'org-slug': { type: 'string' },
      'reset-password': { type: 'boolean', default: false },
    },
  });
  if (!values.email || !values.org) {
    console.error(
      'usage: bootstrap --email <admin email> --org <organization name> [--org-slug s] [--reset-password]',
    );
    process.exit(2);
  }
  const db = createDb();
  try {
    const r = await bootstrapPlatform(db, {
      email: values.email,
      orgName: values.org,
      ...(values['org-slug'] ? { orgSlug: values['org-slug'] } : {}),
      ...(process.env.ONEMCP_ADMIN_PASSWORD ? { password: process.env.ONEMCP_ADMIN_PASSWORD } : {}),
      resetPassword: values['reset-password'],
    });
    console.log(
      `✔ platform admin ${r.createdUser ? 'created' : 'updated'}, organization ${r.createdOrg ? 'created' : 'kept'} (${r.orgId})`,
    );
    if (r.generatedPassword) {
      console.log(
        `\n  Generated password (shown once, store it in your password manager):\n  ${r.generatedPassword}\n`,
      );
    }
  } finally {
    await db.$disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  cli().catch((e: unknown) => {
    console.error(`✖ bootstrap failed: ${(e as Error).message}`);
    process.exit(1);
  });
}
