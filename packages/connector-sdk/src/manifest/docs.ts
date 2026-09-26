import type { SearchDoc } from '../search/index.js';
import type { ConnectorManifest } from './schema.js';

/** Search documents for all capabilities of a manifest. */
export function manifestSearchDocs(m: ConnectorManifest): SearchDoc[] {
  return m.capabilities.map((c) => ({
    id: c.id,
    providerSlug: m.provider.slug,
    providerName: m.provider.name,
    title: c.title,
    summary: c.summary,
    description: c.description,
    tags: c.tags,
  }));
}
