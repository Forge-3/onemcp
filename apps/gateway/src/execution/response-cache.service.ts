import { Inject, Injectable } from '@nestjs/common';
import { canonicalJson, sha256Hex } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import { REDIS } from '../infra/tokens.js';
import type { Selected } from './response-shaper.js';
import type { CredentialMode } from './pricing.js';

/** Upstream response cache (selected data, before projection). BYOK responses are cached per org. */
@Injectable()
export class ResponseCacheService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  key(p: {
    capabilityId: string;
    manifestHash: string;
    args: unknown;
    page: string | number | undefined;
    mode: CredentialMode;
    orgId: string;
  }): string {
    const scope = p.mode === 'byok' ? p.orgId : p.mode;
    return `omcp:cache:${sha256Hex(canonicalJson([p.capabilityId, p.manifestHash, p.args, p.page ?? null, scope]))}`;
  }

  async get(key: string): Promise<Selected | null> {
    const v = await this.redis.get(key);
    return v ? (JSON.parse(v) as Selected) : null;
  }

  async set(key: string, value: Selected, ttlS: number): Promise<void> {
    if (ttlS <= 0) return;
    const s = JSON.stringify(value);
    if (s.length > 1_000_000) return;
    await this.redis.set(key, s, 'EX', ttlS);
  }
}
