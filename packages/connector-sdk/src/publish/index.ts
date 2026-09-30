import { appendAudit, withSystem, type Db } from '@onemcp/db';
import { CHANNELS, DEVELOPER_SLUG_PREFIX, type ConnectorVisibility } from '@onemcp/shared';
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
  /** Owning org of a developer connector (OMCP-1201). Omitted or null = platform connector. */
  ownerOrgId?: string | null;
  /** Visibility of a newly created connector; defaults to `private` when owned, `public` otherwise. */
  visibility?: ConnectorVisibility;
}

/** Thrown inside the publish transaction when the slug already belongs to a different owner. */
class OwnershipConflict extends Error {}

/**
 * Rules that depend on who publishes (the manifest schema cannot know): developer connectors live in the
 * `x_` namespace, cannot claim our upstream cost or be approved by their author; platform connectors stay
 * out of the namespace and cannot carry a seller price (payouts exist only for owned connectors).
 */
export function ownershipIssues(
  m: ConnectorManifest,
  o: { ownerOrgId?: string | null; approve?: boolean },
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const owned = !!o.ownerOrgId;
  const inNamespace = m.provider.slug.startsWith(DEVELOPER_SLUG_PREFIX);
  const prices = [m.pricing, ...m.capabilities.map((c) => c.pricing)];
  if (owned) {
    if (!inNamespace)
      issues.push({
        path: 'provider.slug',
        message: `developer connector slugs must start with "${DEVELOPER_SLUG_PREFIX}"`,
      });
    if (prices.some((p) => (p?.upstream_per_call_micros ?? 0) > 0))
      issues.push({
        path: 'pricing.upstream_per_call_micros',
        message: 'developer connectors set seller_per_call_micros, not an upstream cost',
      });
    if (o.approve)
      issues.push({
        path: '(publish)',
        message: 'developer connectors are published only after platform review',
      });
  } else {
    if (inNamespace)
      issues.push({
        path: 'provider.slug',
        message: `the "${DEVELOPER_SLUG_PREFIX}" slug prefix is reserved for developer connectors`,
      });
    if (prices.some((p) => (p?.seller_per_call_micros ?? 0) > 0))
      issues.push({
        path: 'pricing.seller_per_call_micros',
        message: 'seller_per_call_micros is only allowed for developer-owned connectors',
      });
  }
  return issues;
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
  const { embedder } = opts;
  const actor = opts.actor ?? 'cli';
  const ownerOrgId = opts.ownerOrgId ?? null;
  const rules = ownershipIssues(m, { ownerOrgId, approve: opts.approve === true });
  if (rules.length) return { ok: false, issues: rules };
  const docs = manifestSearchDocs(m);
  const vectors = await embedder.embed(docs.map(docEmbeddingText));
  // Developers cannot self-assign a trust tier.
  const trustTier = ownerOrgId ? 'community' : m.provider.trust_tier;

  let result;
  try {
    result = await publishTx(m, manifestHash, opts, { actor, ownerOrgId, trustTier, vectors });
  } catch (e) {
    if (e instanceof OwnershipConflict) {
      // Deliberately generic: do not reveal who owns the slug.
      return {
        ok: false,
        issues: [{ path: 'provider.slug', message: 'slug is already taken by another owner' }],
      };
    }
    throw e;
  }

  if (result.status === 'published' && opts.bus) {
    await opts.bus.publish(
      CHANNELS.catalogChanged,
      JSON.stringify({ connector: m.provider.slug, version: result.version }),
    );
  }
  return { ok: true, ...result, manifestHash, capabilities: m.capabilities.length };
}

async function publishTx(
  m: ConnectorManifest,
  manifestHash: string,
  opts: PublishOptions,
  ctx: {
    actor: string;
    ownerOrgId: string | null;
    trustTier: string;
    vectors: Float32Array[];
  },
) {
  const { db, embedder } = opts;
  const { actor, ownerOrgId, trustTier, vectors } = ctx;
  return withSystem(db, 'catalog publish (control plane)', async (tx) => {
    const existing = await tx.connector.findUnique({ where: { slug: m.provider.slug } });
    if (existing && (existing.ownerOrgId ?? null) !== ownerOrgId) throw new OwnershipConflict();

    const provider = await tx.provider.upsert({
      where: { slug: m.provider.slug },
      update: {
        name: m.provider.name,
        homepage: m.provider.homepage ?? null,
        trustTier,
      },
      create: {
        slug: m.provider.slug,
        name: m.provider.name,
        homepage: m.provider.homepage ?? null,
        trustTier,
      },
    });
    const connector = await tx.connector.upsert({
      where: { slug: m.provider.slug },
      update: { adapter: m.adapter },
      create: {
        slug: m.provider.slug,
        providerId: provider.id,
        adapter: m.adapter,
        ownerOrgId,
        visibility: opts.visibility ?? (ownerOrgId ? 'private' : 'public'),
      },
    });

    // Two publishes of a NEW slug can both pass the check above; the upsert then hands the loser the row the
    // winner created. Never attach a version to a connector someone else owns: roll the transaction back.
    if ((connector.ownerOrgId ?? null) !== ownerOrgId) throw new OwnershipConflict();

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
        payload: { manifestHash, capabilities: m.capabilities.length, ownerOrgId },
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
}
