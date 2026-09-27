import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  createEmbedder,
  effectivePricing,
  isFreeCapability,
  validateManifest,
  type ConnectorManifest,
  type Embedder,
} from '@onemcp/connector-sdk';
import { publishManifest, type PublishResult } from '@onemcp/connector-sdk/publish';
import { withSystem, type Db } from '@onemcp/db';
import { CHANNELS, Money } from '@onemcp/shared';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { ApiError } from '../common/http-error.js';
import { CONFIG, type ApiConfig } from '../config/config.js';
import { DB, LOGGER, REDIS } from '../infra/tokens.js';

export const LEGAL_CHECKLIST = [
  { id: 'tos_reviewed', label: 'ToS dostawcy przeczytane; użycie przez agentów AI dozwolone' },
  { id: 'resale_or_byok', label: 'Płatne źródło: umowa resellerska albo tryb BYOK' },
  { id: 'personal_data', label: 'Dane osobowe (RODO): minimalizacja, podstawa prawna' },
  { id: 'database_rights', label: 'Prawo sui generis do baz danych / scraping przeanalizowane' },
  {
    id: 'descriptions_reviewed',
    label: 'Opisy capabilities sprawdzone pod kątem prompt injection',
  },
] as const;

function costLabel(m: ConnectorManifest, c: ConnectorManifest['capabilities'][number]): string {
  const p = effectivePricing(m, c);
  if (m.auth.byok === 'required')
    return p.platform_fee_micros
      ? `BYOK + ${Money.toUsdString(BigInt(p.platform_fee_micros), { minDecimals: 0 })}`
      : 'BYOK';
  if (isFreeCapability(p)) return 'free';
  const up = BigInt(p.upstream_per_call_micros);
  return Money.toUsdString(up + Money.bps(up, p.markup_bps) + BigInt(p.platform_fee_micros), {
    minDecimals: 0,
  });
}

/** Catalog in the control plane: browsing, import (draft → review → published), legal checklist. */
@Injectable()
export class CatalogAdminService implements OnModuleInit {
  private embedder: Embedder | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly cfg: ApiConfig,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async onModuleInit(): Promise<void> {
    this.embedder = await createEmbedder({
      provider: this.cfg.EMBEDDINGS_PROVIDER,
      model: this.cfg.EMBEDDINGS_MODEL,
      cacheDir: this.cfg.EMBEDDINGS_CACHE_DIR,
      log: (m) => this.log.warn(m),
    });
  }

  async publishedCatalog() {
    const connectors = await this.db.connector.findMany({
      where: { currentVersion: { status: 'published' } },
      include: { provider: true, currentVersion: true },
      orderBy: { slug: 'asc' },
    });
    return connectors.map((c) => {
      const v = validateManifest(c.currentVersion!.manifest);
      const m = v.ok ? v.manifest : null;
      return {
        slug: c.slug,
        name: c.provider.name,
        homepage: c.provider.homepage,
        trustTier: c.provider.trustTier,
        adapter: c.adapter,
        version: c.currentVersion!.version,
        description: m?.provider.description ?? null,
        auth: m
          ? {
              type: m.auth.type,
              byok: m.auth.byok,
              credential: m.auth.credential ?? null,
              optional: m.auth.optional,
            }
          : null,
        legal: m?.legal ?? null,
        capabilities: (m?.capabilities ?? []).map((cap) => ({
          id: cap.id,
          title: cap.title,
          summary: cap.summary,
          tags: cap.tags,
          cost: costLabel(m!, cap),
          cacheTtlS: cap.cache_ttl_s ?? m!.defaults.cache_ttl_s,
          inputSchema: cap.input_schema,
          outputHint: cap.response.output_hint ?? null,
          examples: cap.examples ?? [],
        })),
      };
    });
  }

  async versions(status?: string) {
    const rows = await this.db.connectorVersion.findMany({
      where: status ? { status: status as never } : {},
      include: {
        connector: { include: { provider: true } },
        _count: { select: { capabilities: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((v) => ({
      id: v.id,
      connector: v.connector.slug,
      provider: v.connector.provider.name,
      version: v.version,
      status: v.status,
      source: v.source,
      manifestHash: v.manifestHash,
      capabilities: v._count.capabilities,
      createdBy: v.createdBy,
      createdAt: v.createdAt,
      reviewedBy: v.reviewedBy,
      reviewedAt: v.reviewedAt,
      reviewNotes: v.reviewNotes,
      legalChecklist: v.legalChecklist,
      isCurrent: v.connector.currentVersionId === v.id,
    }));
  }

  async version(id: string) {
    const v = await this.db.connectorVersion.findUnique({
      where: { id },
      include: { connector: true },
    });
    if (!v) throw new ApiError('NOT_FOUND', 'Version not found.');
    const prev =
      v.connector.currentVersionId && v.connector.currentVersionId !== v.id
        ? await this.db.connectorVersion.findUnique({ where: { id: v.connector.currentVersionId } })
        : null;
    return {
      ...v,
      manifest: v.manifest,
      previous: prev ? { id: prev.id, version: prev.version, manifest: prev.manifest } : null,
      checklist: LEGAL_CHECKLIST,
    };
  }

  /** Submit a manifest (from Studio/import): validated, stored as a new version in `review`. */
  async submit(raw: unknown, actor: string, source: string): Promise<PublishResult> {
    const v = validateManifest(raw);
    if (!v.ok) return v;
    return publishManifest(v.manifest, v.manifestHash, {
      db: this.db,
      embedder: this.embedder!,
      approve: false,
      actor,
      source,
    });
  }

  async approve(
    id: string,
    actor: string,
    checklist: Record<string, boolean>,
    notes: string | null,
  ) {
    const missing = LEGAL_CHECKLIST.filter((c) => !checklist[c.id]).map((c) => c.id);
    if (missing.length)
      throw new ApiError('BAD_REQUEST', `Legal checklist incomplete: ${missing.join(', ')}.`);
    const v = await this.db.connectorVersion.findUnique({ where: { id } });
    if (!v) throw new ApiError('NOT_FOUND', 'Version not found.');
    if (v.status !== 'review')
      throw new ApiError('CONFLICT', `Version is ${v.status}, not in review.`);
    const parsed = validateManifest(v.manifest);
    if (!parsed.ok) throw new ApiError('BAD_REQUEST', 'Stored manifest is no longer valid.');
    await withSystem(this.db, 'catalog approve: legal checklist', (tx) =>
      tx.connectorVersion.update({
        where: { id },
        data: { legalChecklist: checklist, reviewNotes: notes },
      }),
    );
    const r = await publishManifest(parsed.manifest, v.manifestHash, {
      db: this.db,
      embedder: this.embedder!,
      approve: true,
      actor,
      bus: { publish: (ch, msg) => this.redis.publish(ch, msg) },
    });
    return r;
  }

  async reject(id: string, actor: string, notes: string) {
    await withSystem(this.db, 'catalog reject', async (tx) => {
      const n = await tx.connectorVersion.updateMany({
        where: { id, status: 'review' },
        data: { status: 'rejected', reviewedBy: actor, reviewedAt: new Date(), reviewNotes: notes },
      });
      if (n.count === 0) throw new ApiError('CONFLICT', 'Version is not in review.');
    });
    return { ok: true };
  }

  /** Unpublish a connector (e.g. rug-pull detected, legal issue). */
  async deprecate(slug: string) {
    await this.db.connector.update({ where: { slug }, data: { currentVersionId: null } });
    await this.redis.publish(
      CHANNELS.catalogChanged,
      JSON.stringify({ connector: slug, deprecated: true }),
    );
    return { ok: true };
  }
}
