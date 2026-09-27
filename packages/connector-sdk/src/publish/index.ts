import { appendAudit, withSystem, type Db } from '@onemcp/db';
import { CHANNELS } from '@onemcp/shared';
import type { Embedder } from '../embeddings/embedder.js';
import { loadManifestDir, validateManifest, type ValidationIssue } from '../manifest/load.js';
import { effectivePricing, type ConnectorManifest } from '../manifest/schema.js';
import { docEmbeddingText } from '../search/index.js';
import { manifestSearchDocs } from '../manifest/docs.js';

export interface Publisher {
  publish(channel: string, message: string): Promise<unknown>;
}

export interface PublishOptions {
  db: Db;
  embedder: Embedder;
  /** Redis (or compatible) client for `catalog:changed`. */
  bus?: Publisher | undefined;
  /** Publish immediately (status `published`) instead of `review`. Requires a reviewer. */
  approve?: boolean;
  actor?: string;
  source?: string;
}

export type PublishResult =
  | {
      ok: true;
      connectorId: string;
      versionId: string;
      version: number;
      status: string;
      manifestHash: string;
      capabilities: number;
      reused: boolean;
    }
  | { ok: false; issues: ValidationIssue[] };

export function vectorLiteral(v: Float32Array): string {
  return `[${Array.from(v, (x) => (Number.isFinite(x) ? x.toFixed(6) : '0')).join(',')}]`;
}

export async function publishConnectorDir(
  dir: string,
  opts: PublishOptions,
): Promise<PublishResult> {
  const v = await loadManifestDir(dir);
  if (!v.ok) return v;
  return publishManifest(v.manifest, v.manifestHash, opts);
}

export async function publishRawManifest(
  raw: unknown,
  opts: PublishOptions,
): Promise<PublishResult> {
  const v = validateManifest(raw);
  if (!v.ok) return v;
  return publishManifest(v.manifest, v.manifestHash, opts);
}

/**
 * Store a manifest as an immutable ConnectorVersion with Capabilities + embeddings. Same hash → reuse.
 * With `approve`, the version becomes the connector's current published version and `catalog:changed`
 * is emitted.
 */
export async function publishManifest(
  m: ConnectorManifest,
  manifestHash: string,
  opts: PublishOptions,
): Promise<PublishResult> {
  const { db, embedder } = opts;
  const actor = opts.actor ?? 'cli';
  const docs = manifestSearchDocs(m);
  const vectors = await embedder.embed(docs.map(docEmbeddingText));

  const result = await withSystem(db, 'catalog publish (control plane)', async (tx) => {
    const provider = await tx.provider.upsert({
      where: { slug: m.provider.slug },
      update: {
        name: m.provider.name,
        homepage: m.provider.homepage ?? null,
        trustTier: m.provider.trust_tier,
      },
      create: {
        slug: m.provider.slug,
        name: m.provider.name,
        homepage: m.provider.homepage ?? null,
        trustTier: m.provider.trust_tier,
      },
    });
    const connector = await tx.connector.upsert({
      where: { slug: m.provider.slug },
      update: { adapter: m.adapter },
      create: { slug: m.provider.slug, providerId: provider.id, adapter: m.adapter },
    });

    let version = await tx.connectorVersion.findUnique({
      where: { connectorId_manifestHash: { connectorId: connector.id, manifestHash } },
    });
    const reused = !!version;
    if (!version) {
      const last = await tx.connectorVersion.findFirst({
        where: { connectorId: connector.id },
        orderBy: { version: 'desc' },
      });
      version = await tx.connectorVersion.create({
        data: {
          connectorId: connector.id,
          version: (last?.version ?? 0) + 1,
          manifest: JSON.parse(JSON.stringify(m)),
          manifestHash,
          status: 'review',
          source: opts.source ?? 'manifest',
          createdBy: actor,
        },
      });
      for (const [i, c] of m.capabilities.entries()) {
        const pricing = effectivePricing(m, c);
        const cap = await tx.capability.create({
          data: {
            capabilityId: c.id,
            connectorVersionId: version.id,
            providerSlug: m.provider.slug,
            title: c.title,
            summary: c.summary,
            description: c.description ?? null,
            tags: c.tags,
            inputSchema: JSON.parse(JSON.stringify(c.input_schema)),
            outputHint: c.response.output_hint ?? null,
            pricing: JSON.parse(JSON.stringify(pricing)),
            cacheTtlS: c.cache_ttl_s ?? m.defaults.cache_ttl_s,
            definitionHash: m.mcp?.tool_hashes[c.tool ?? ''] ?? null,
            embeddingModel: embedder.model,
          },
        });
        const vec = vectors[i];
        if (vec && vec.length === 384) {
          await tx.$executeRaw`UPDATE "Capability" SET "embedding" = ${vectorLiteral(vec)}::vector WHERE "id" = ${cap.id}`;
        }
      }
      await appendAudit(tx, {
        orgId: null,
        actor,
        action: 'catalog.version.created',
        target: `${m.provider.slug}@${version.version}`,
        payload: { manifestHash, capabilities: m.capabilities.length },
      });
    }

    if (opts.approve && version.status !== 'published') {
      await tx.connectorVersion.updateMany({
        where: { connectorId: connector.id, status: 'published', id: { not: version.id } },
        data: { status: 'deprecated' },
      });
      version = await tx.connectorVersion.update({
        where: { id: version.id },
        data: { status: 'published', reviewedBy: actor, reviewedAt: new Date() },
      });
      await tx.connector.update({
        where: { id: connector.id },
        data: { currentVersionId: version.id },
      });
      await appendAudit(tx, {
        orgId: null,
        actor,
        action: 'catalog.version.published',
        target: `${m.provider.slug}@${version.version}`,
        payload: { manifestHash },
      });
    }
    return {
      connectorId: connector.id,
      versionId: version.id,
      version: version.version,
      status: version.status,
      reused,
    };
  });

  if (result.status === 'published' && opts.bus) {
    await opts.bus.publish(
      CHANNELS.catalogChanged,
      JSON.stringify({ connector: m.provider.slug, version: result.version }),
    );
  }
  return { ok: true, ...result, manifestHash, capabilities: m.capabilities.length };
}
