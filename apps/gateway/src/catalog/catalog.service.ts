import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  createEmbedder,
  effectivePricing,
  isFreeCapability,
  SearchIndex,
  validateManifest,
  type CapabilityManifest,
  type ConnectorManifest,
  type Embedder,
  type Pricing,
  type SearchDoc,
} from '@onemcp/connector-sdk';
import { withSystem, type Db } from '@onemcp/db';
import { CHANNELS } from '@onemcp/shared';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import type { Logger } from 'pino';
import { CONFIG, type GatewayConfig } from '../config/config.js';
import { BusService } from '../infra/bus.service.js';
import { DB, LOGGER } from '../infra/tokens.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;

export interface RuntimeCapability extends SearchDoc {
  manifest: ConnectorManifest;
  cap: CapabilityManifest;
  manifestHash: string;
  pricing: Pricing;
  free: boolean;
  /** null = platform connector; otherwise the org that owns this developer connector (OMCP-1201). */
  ownerOrgId: string | null;
  visibility: 'public' | 'private';
  byok: ConnectorManifest['auth']['byok'];
  authType: ConnectorManifest['auth']['type'];
  cacheTtlS: number;
  timeoutMs: number;
  argsHint: string;
  validate: ValidateFunction;
}

interface Row {
  capabilityId: string;
  embedding: string | null;
  embeddingModel: string | null;
  manifest: unknown;
  manifestHash: string;
  ownerOrgId: string | null;
  visibility: 'public' | 'private';
}

/**
 * A private connector is visible and callable only by the org that owns it; everything else is public.
 * Every lookup that answers an agent goes through this (see `CatalogService.get`), never around it.
 */
export function isVisibleTo(
  c: Pick<RuntimeCapability, 'visibility' | 'ownerOrgId'>,
  orgId: string,
): boolean {
  return c.visibility === 'public' || c.ownerOrgId === orgId;
}

/** Short args signature for cards: required plain, optional with `?` (docs/meta-tools.md). */
export function argsHint(schema: Record<string, unknown>): string {
  const props = Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {});
  const req = new Set((schema.required as string[] | undefined) ?? []);
  const parts = [
    ...props.filter((p) => req.has(p)),
    ...props.filter((p) => !req.has(p)).map((p) => `${p}?`),
  ];
  const s = parts.join(', ');
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

function parseVector(text: string | null): Float32Array | undefined {
  if (!text) return undefined;
  const nums = text.slice(1, -1).split(',').map(Number);
  return nums.length === 384 ? Float32Array.from(nums) : undefined;
}

/**
 * In-memory catalog: published capabilities of current connector versions, a hybrid search index, and
 * precompiled argument validators (cached per manifestHash). Reloaded on `catalog:changed`.
 */
@Injectable()
export class CatalogService implements OnModuleInit {
  private index: SearchIndex<RuntimeCapability> | null = null;
  private embedder: Embedder | null = null;
  private readonly validators = new Map<string, ValidateFunction>();
  private readonly ajv = new Ajv2020({
    strict: false,
    allErrors: false,
    useDefaults: true,
    coerceTypes: true,
  });
  private loading: Promise<void> | null = null;
  loadedAt: Date | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: GatewayConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(BusService) private readonly bus: BusService,
  ) {
    addFormats(this.ajv);
  }

  async onModuleInit(): Promise<void> {
    this.embedder = await createEmbedder({
      provider: this.cfg.EMBEDDINGS_PROVIDER,
      model: this.cfg.EMBEDDINGS_MODEL,
      cacheDir: this.cfg.EMBEDDINGS_CACHE_DIR,
      log: (m) => this.log.warn(m),
    });
    await this.reload();
    await this.bus.subscribe(CHANNELS.catalogChanged, () => this.reload());
  }

  get size(): number {
    return this.index?.size ?? 0;
  }

  /** The capability, if `orgId` may see it. A private connector of another org answers exactly like a missing one. */
  get(id: string, orgId: string): RuntimeCapability | undefined {
    const c = this.index?.get(id);
    return c && isVisibleTo(c, orgId) ? c : undefined;
  }

  searchIndex(): SearchIndex<RuntimeCapability> {
    if (!this.index) throw new Error('Catalog not loaded');
    return this.index;
  }

  async reload(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.doReload().finally(() => (this.loading = null));
    return this.loading;
  }

  private async doReload(): Promise<void> {
    const t0 = performance.now();
    // The index holds every published capability, private ones included (control-plane read, RLS bypass);
    // who may see a private one is decided per request (`isVisibleTo`), never by what is loaded.
    const rows = await withSystem(
      this.db,
      'gateway: load catalog',
      (tx) =>
        tx.$queryRaw<Row[]>`
        SELECT c."capabilityId", c."embedding"::text AS embedding, c."embeddingModel",
               cv."manifest", cv."manifestHash", cn."ownerOrgId", cn."visibility"::text AS visibility
        FROM "Capability" c
        JOIN "ConnectorVersion" cv ON cv."id" = c."connectorVersionId"
        JOIN "Connector" cn ON cn."currentVersionId" = cv."id"
        WHERE cv."status" = 'published'`,
    );
    const manifests = new Map<string, ConnectorManifest | null>();
    const docs: RuntimeCapability[] = [];
    for (const r of rows) {
      let m = manifests.get(r.manifestHash);
      if (m === undefined) {
        const v = validateManifest(r.manifest);
        m = v.ok ? v.manifest : null;
        if (!v.ok)
          this.log.error(
            { manifestHash: r.manifestHash, issues: v.issues.slice(0, 3) },
            'invalid stored manifest skipped',
          );
        manifests.set(r.manifestHash, m);
      }
      if (!m) continue;
      const cap = m.capabilities.find((c) => c.id === r.capabilityId);
      if (!cap) continue;
      const vkey = `${r.manifestHash}:${cap.id}`;
      let validate = this.validators.get(vkey);
      if (!validate) {
        validate = this.ajv.compile(cap.input_schema);
        this.validators.set(vkey, validate);
      }
      const pricing = effectivePricing(m, cap);
      docs.push({
        id: cap.id,
        providerSlug: m.provider.slug,
        providerName: m.provider.name,
        title: cap.title,
        summary: cap.summary,
        description: cap.description,
        tags: cap.tags,
        embedding: r.embeddingModel === this.embedder!.model ? parseVector(r.embedding) : undefined,
        manifest: m,
        cap,
        manifestHash: r.manifestHash,
        pricing,
        free: isFreeCapability(pricing) && m.auth.byok !== 'required',
        ownerOrgId: r.ownerOrgId,
        visibility: r.visibility,
        byok: m.auth.byok,
        authType: m.auth.type,
        cacheTtlS: cap.cache_ttl_s ?? m.defaults.cache_ttl_s,
        timeoutMs: Math.min(
          cap.timeout_ms ?? m.defaults.timeout_ms,
          this.cfg.GATEWAY_UPSTREAM_TIMEOUT_MS,
        ),
        argsHint: argsHint(cap.input_schema),
        validate,
      });
    }
    this.index = await new SearchIndex<RuntimeCapability>(this.embedder!).build(docs);
    this.loadedAt = new Date();
    this.log.info(
      {
        capabilities: docs.length,
        embedder: this.embedder!.model,
        ms: Math.round(performance.now() - t0),
      },
      'catalog loaded',
    );
  }
}
