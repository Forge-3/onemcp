import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CredentialSecret } from '@onemcp/connector-sdk';
import { withOrg, withSystem, type Db } from '@onemcp/db';
import { CHANNELS, decryptSecret, OnemcpError, type KmsProvider } from '@onemcp/shared';
import { LRUCache } from 'lru-cache';
import { BusService } from '../infra/bus.service.js';
import { DB, KMS } from '../infra/tokens.js';
import type { RuntimeCapability } from '../catalog/catalog.service.js';

interface StoredSecret {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  dekWrapped: Uint8Array;
  kmsKeyId: string;
}

const NONE = Symbol('none');

/** Platform credential from ENV: CREDENTIAL_<NAME> or legacy <NAME>_API_KEY (dev only; prod: KMS-backed DB). */
export function platformSecretFromEnv(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const upper = name.toUpperCase();
  return env[`CREDENTIAL_${upper}`] || env[`${upper}_API_KEY`] || undefined;
}

/**
 * Credential selection: BYOK > platform (per manifest `auth.byok`). Only ciphertext is cached; secrets are
 * decrypted per call, in memory, and never logged.
 */
@Injectable()
export class CredentialsService implements OnModuleInit {
  private readonly byok = new LRUCache<string, StoredSecret | typeof NONE>({
    max: 20_000,
    ttl: 60_000,
  });
  private readonly platform = new LRUCache<string, StoredSecret | typeof NONE>({
    max: 1_000,
    ttl: 60_000,
  });

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KMS) private readonly kms: KmsProvider | null,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe(CHANNELS.credentialsChanged, (msg) => {
      try {
        const { orgId } = JSON.parse(msg) as { orgId?: string | null };
        if (orgId)
          for (const k of this.byok.keys()) if (k.startsWith(`${orgId}:`)) this.byok.delete(k);
        if (!orgId) {
          this.platform.clear();
          this.byok.clear();
          this.orgNames.clear();
        }
      } catch {
        this.byok.clear();
      }
    });
  }

  private async loadByok(orgId: string, name: string): Promise<StoredSecret | null> {
    const k = `${orgId}:${name}`;
    const hit = this.byok.get(k);
    if (hit) return hit === NONE ? null : hit;
    const row = await withOrg(this.db, orgId, (tx) =>
      tx.credential.findFirst({
        where: { orgId, name, mode: 'byok', revokedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    );
    this.byok.set(k, row ?? NONE);
    return row;
  }

  private async loadPlatform(name: string): Promise<StoredSecret | null> {
    const hit = this.platform.get(name);
    if (hit) return hit === NONE ? null : hit;
    const row = await withSystem(this.db, 'gateway platform credential', (tx) =>
      tx.credential.findFirst({
        where: { orgId: null, name, mode: 'platform', revokedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    );
    this.platform.set(name, row ?? NONE);
    return row;
  }

  private async decrypt(s: StoredSecret): Promise<string> {
    if (!this.kms) throw new OnemcpError('INTERNAL', 'Credential store is not configured.');
    return decryptSecret(this.kms, s);
  }

  private readonly orgNames = new LRUCache<string, Set<string>>({ max: 20_000, ttl: 60_000 });

  /** Names of the org's active BYOK credentials (one cached query; used to rank search results). */
  async byokNames(orgId: string): Promise<Set<string>> {
    const hit = this.orgNames.get(orgId);
    if (hit) return hit;
    const rows = await withOrg(this.db, orgId, (tx) =>
      tx.credential.findMany({
        where: { orgId, mode: 'byok', revokedAt: null },
        select: { name: true },
      }),
    );
    const names = new Set(rows.map((r) => r.name));
    this.orgNames.set(orgId, names);
    return names;
  }

  /** Whether the org has a BYOK credential for this capability (for search cards). */
  async hasByok(orgId: string, cap: RuntimeCapability): Promise<boolean> {
    const name = cap.manifest.auth.credential;
    return !!name && !!(await this.loadByok(orgId, name));
  }

  async resolve(orgId: string, cap: RuntimeCapability): Promise<CredentialSecret | null> {
    const auth = cap.manifest.auth;
    if (auth.type === 'none' || !auth.credential) return null;
    if (auth.byok !== 'forbidden') {
      const b = await this.loadByok(orgId, auth.credential);
      if (b) return { secret: await this.decrypt(b), mode: 'byok' };
    }
    if (auth.byok !== 'required') {
      const env = platformSecretFromEnv(auth.credential);
      if (env) return { secret: env, mode: 'platform' };
      const p = await this.loadPlatform(auth.credential);
      if (p) return { secret: await this.decrypt(p), mode: 'platform' };
    }
    if (auth.optional) return null;
    throw new OnemcpError(
      'FORBIDDEN',
      auth.byok === 'required'
        ? `${cap.manifest.provider.name} requires your own API key (BYOK credential "${auth.credential}"); add it in the dashboard.`
        : `${cap.manifest.provider.name} is not configured on this platform.`,
    );
  }
}
