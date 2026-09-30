import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { withOrg, type Db } from '@onemcp/db';
import { CHANNELS, OnemcpError } from '@onemcp/shared';
import { LRUCache } from 'lru-cache';
import { BusService } from '../infra/bus.service.js';
import { DB } from '../infra/tokens.js';

export interface OrgInfo {
  id: string;
  slug: string;
  status: 'active' | 'restricted' | 'suspended';
  billingMode: 'prepaid' | 'postpaid';
  creditLimitMicros: bigint;
  allow: string[];
  deny: string[];
  dailyLimitMicros: bigint | null;
  monthlyLimitMicros: bigint | null;
  /** Keep scrubbed search text for demand analytics (OMCP-1302); false = counters and signals only. */
  searchTextAnalytics: boolean;
}

/** Org + policy snapshot, cached 30 s and invalidated via `policies:changed` pub/sub. */
@Injectable()
export class OrgService implements OnModuleInit {
  private readonly cache = new LRUCache<string, OrgInfo>({ max: 10_000, ttl: 30_000 });

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(BusService) private readonly bus: BusService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe(CHANNELS.policiesChanged, (msg) => {
      try {
        const { orgId } = JSON.parse(msg) as { orgId?: string };
        if (orgId) this.cache.delete(orgId);
        else this.cache.clear();
      } catch {
        this.cache.clear();
      }
    });
  }

  async get(orgId: string): Promise<OrgInfo> {
    const hit = this.cache.get(orgId);
    if (hit) return hit;
    const info = await withOrg(this.db, orgId, async (tx) => {
      const org = await tx.org.findUnique({ where: { id: orgId }, include: { policy: true } });
      if (!org) return null;
      return {
        id: org.id,
        slug: org.slug,
        status: org.status,
        billingMode: org.billingMode,
        creditLimitMicros: org.billingMode === 'postpaid' ? org.creditLimitMicros : 0n,
        allow: org.policy?.allow ?? [],
        deny: org.policy?.deny ?? [],
        dailyLimitMicros: org.policy?.dailyLimitMicros ?? null,
        monthlyLimitMicros: org.policy?.monthlyLimitMicros ?? null,
        searchTextAnalytics: org.searchTextAnalytics,
      } satisfies OrgInfo;
    });
    if (!info) throw new OnemcpError('UNAUTHENTICATED', 'Organization not found.');
    this.cache.set(orgId, info);
    return info;
  }
}
