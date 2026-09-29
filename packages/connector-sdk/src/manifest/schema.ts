import { z } from 'zod';
import { collectRefs, templateRefs } from './templates.js';

const SLUG = /^[a-z][a-z0-9_]{1,40}$/;
const SEGMENT = /^[a-z0-9_]+$/;
const HOST = /^(?=.{1,253}$)([a-z0-9-]+\.)*[a-z0-9-]+$/;
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'cookie',
]);

const JsonSchemaObject = z
  .object({ type: z.literal('object') })
  .catchall(z.unknown())
  .describe('JSON Schema (draft 2020-12 subset) of the capability arguments');

const PricingSchema = z
  .object({
    currency: z.literal('USD').default('USD'),
    upstream_per_call_micros: z.number().int().min(0).default(0),
    markup_bps: z.number().int().min(0).max(100_000).default(0),
    per_unit: z
      .object({
        field: z
          .string()
          .min(1)
          .describe('JSONPath-lite to a number or array (array → its length)'),
        micros: z.number().int().min(0),
      })
      .optional(),
    platform_fee_micros: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Our fee per call (charged also for BYOK and free upstreams)'),
    // Optional without a default on purpose: existing manifests keep their manifestHash.
    seller_per_call_micros: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Developer price per call, paid out to the connector owner minus the platform share. ' +
          'Accepted only for developer-owned connectors; mutually exclusive with upstream_per_call_micros',
      ),
  })
  .strict();
export type Pricing = z.infer<typeof PricingSchema>;

const PaginationSchema = z
  .object({
    style: z.enum(['page', 'offset', 'cursor']),
    param: z.string().min(1).describe('Query parameter carrying the page/offset/cursor'),
    start: z.number().int().min(0).default(1),
    page_size: z.number().int().min(1).optional(),
    next_cursor_path: z
      .string()
      .optional()
      .describe('For style=cursor: JSONPath-lite to next cursor'),
  })
  .strict();

const RequestSchema = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    path: z.string().startsWith('/').max(500),
    query: z.record(z.string(), z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
  })
  .strict();

const CapabilitySchema = z
  .object({
    id: z.string().max(128),
    title: z.string().min(1).max(80),
    summary: z.string().min(10).max(160),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().min(1).max(40)).max(20).default([]),
    base_url: z
      .url()
      .optional()
      .describe('Override of the connector base_url (host must be allowlisted)'),
    request: RequestSchema.optional(),
    tool: z.string().optional().describe('mcp-upstream: upstream tool name'),
    input_schema: JsonSchemaObject,
    response: z
      .object({ select: z.string().default('$'), output_hint: z.string().max(300).optional() })
      .strict()
      .default({ select: '$' }),
    pagination: PaginationSchema.optional(),
    cache_ttl_s: z.number().int().min(0).max(86_400).optional(),
    timeout_ms: z.number().int().min(100).max(60_000).optional(),
    pricing: PricingSchema.partial().optional(),
    handoff: z.enum(['allowed', 'forbidden']).default('forbidden'),
    examples: z.array(z.record(z.string(), z.unknown())).max(5).optional(),
  })
  .strict();
export type CapabilityManifest = z.infer<typeof CapabilitySchema>;

export const ConnectorManifestSchema = z
  .object({
    schema: z.literal('onemcp/connector@1'),
    provider: z
      .object({
        slug: z.string().regex(SLUG, 'provider.slug: lowercase snake_case'),
        name: z.string().min(1).max(80),
        homepage: z.url().optional(),
        trust_tier: z.enum(['verified', 'community', 'experimental']).default('community'),
        description: z.string().max(500).optional(),
        contact: z
          .string()
          .max(200)
          .optional()
          .describe('Where to reach the API owner: an e-mail address or a URL (informational)'),
        support_url: z.url().optional(),
      })
      .strict(),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'version: semver, e.g. 1.2.0')
      .optional()
      .describe('Owner-declared version of the API description (informational)'),
    source_url: z
      .url()
      .optional()
      .describe(
        'Where the manifest was generated from, e.g. the OpenAPI document URL (provenance)',
      ),
    adapter: z.enum(['openapi', 'http-manifest', 'mcp-upstream', 'browser']),
    base_url: z.url().refine((u) => /^https?:\/\//.test(u), 'base_url must be http(s)'),
    egress: z.object({ allow_hosts: z.array(z.string().regex(HOST)).min(1).max(20) }).strict(),
    auth: z
      .object({
        type: z
          .enum(['none', 'header', 'query', 'bearer', 'basic', 'oauth2_client_credentials'])
          .default('none'),
        name: z.string().min(1).max(100).optional(),
        prefix: z.string().max(40).optional(),
        credential: z.string().regex(SLUG).optional(),
        byok: z.enum(['allowed', 'required', 'forbidden']).default('forbidden'),
        optional: z
          .boolean()
          .default(false)
          .describe('Call without credentials when none is configured'),
      })
      .strict()
      .default({ type: 'none', byok: 'forbidden', optional: false }),
    defaults: z
      .object({
        timeout_ms: z.number().int().min(100).max(60_000).default(8000),
        cache_ttl_s: z.number().int().min(0).max(86_400).default(0),
        rate_limit: z
          .object({ rps: z.number().min(0.1).max(10_000) })
          .strict()
          .optional(),
      })
      .strict()
      .default({ timeout_ms: 8000, cache_ttl_s: 0 }),
    pricing: PricingSchema.optional(),
    legal: z
      .object({
        resale_approved: z.boolean(),
        tos_url: z.url().optional(),
        notes: z.string().max(1000).optional(),
      })
      .strict(),
    mcp: z
      .object({
        url: z.url(),
        tool_hashes: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).default({}),
      })
      .strict()
      .optional(),
    capabilities: z.array(CapabilitySchema).min(1).max(500),
  })
  .strict()
  .superRefine((m, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    const host = new URL(m.base_url).hostname;
    if (!m.egress.allow_hosts.includes(host))
      issue(['egress', 'allow_hosts'], `base_url host ${host} must be allowlisted`);
    if (m.mcp && !m.egress.allow_hosts.includes(new URL(m.mcp.url).hostname)) {
      issue(['mcp', 'url'], 'mcp.url host must be allowlisted');
    }
    if (m.adapter === 'mcp-upstream' && !m.mcp)
      issue(['mcp'], 'adapter mcp-upstream requires mcp.url');
    if (
      ['header', 'query', 'basic', 'oauth2_client_credentials'].includes(m.auth.type) &&
      m.auth.type !== 'basic' &&
      !m.auth.name
    ) {
      issue(['auth', 'name'], `auth.type=${m.auth.type} requires auth.name`);
    }
    if (m.auth.type !== 'none' && !m.auth.credential)
      issue(['auth', 'credential'], 'auth requires a credential name');
    if (m.auth.name && FORBIDDEN_HEADERS.has(m.auth.name.toLowerCase()))
      issue(['auth', 'name'], 'forbidden header');

    // Legal gate: reselling a paid upstream requires approval, otherwise BYOK only.
    const paid = (p: { upstream_per_call_micros?: number | undefined } | undefined) =>
      (p?.upstream_per_call_micros ?? 0) > 0;
    const anyPaid = paid(m.pricing) || m.capabilities.some((c) => paid(c.pricing));
    if (anyPaid && !m.legal.resale_approved && m.auth.byok !== 'required') {
      issue(
        ['legal', 'resale_approved'],
        'paid upstream without resale approval must set auth.byok: required',
      );
    }

    // A seller price and our own upstream cost are two different business models; never both.
    const seller = (p: { seller_per_call_micros?: number | undefined } | undefined) =>
      (p?.seller_per_call_micros ?? 0) > 0;
    if (
      (seller(m.pricing) || m.capabilities.some((c) => seller(c.pricing))) &&
      (paid(m.pricing) || m.capabilities.some((c) => paid(c.pricing)))
    ) {
      issue(
        ['pricing', 'seller_per_call_micros'],
        'seller_per_call_micros cannot be combined with upstream_per_call_micros',
      );
    }

    const seen = new Set<string>();
    m.capabilities.forEach((c, i) => {
      const parts = c.id.split('.');
      if (
        parts.length !== 3 ||
        parts[0] !== m.provider.slug ||
        !parts.slice(1).every((p) => SEGMENT.test(p))
      ) {
        issue(
          ['capabilities', i, 'id'],
          `id must be ${m.provider.slug}.<group>.<action> in snake_case`,
        );
      }
      if (seen.has(c.id)) issue(['capabilities', i, 'id'], `duplicate id ${c.id}`);
      seen.add(c.id);

      if (c.base_url && !m.egress.allow_hosts.includes(new URL(c.base_url).hostname)) {
        issue(['capabilities', i, 'base_url'], 'capability base_url host must be allowlisted');
      }
      if (m.adapter === 'mcp-upstream') {
        if (!c.tool) issue(['capabilities', i, 'tool'], 'mcp-upstream capability requires tool');
        else if (!m.mcp?.tool_hashes[c.tool])
          issue(['mcp', 'tool_hashes'], `tool "${c.tool}" must be pinned (run import-mcp)`);
        return;
      }
      if (!c.request) {
        issue(['capabilities', i, 'request'], 'request is required for http adapters');
        return;
      }
      const props = (c.input_schema.properties ?? {}) as Record<string, unknown>;
      const check = (where: (string | number)[], value: unknown) => {
        try {
          for (const ref of collectRefs(value)) {
            if (!(ref in props)) issue(where, `template references unknown arg "${ref}"`);
          }
        } catch (e) {
          issue(where, (e as Error).message);
        }
      };
      try {
        for (const ref of templateRefs(c.request.path))
          if (!(ref in props))
            issue(['capabilities', i, 'request', 'path'], `unknown arg "${ref}"`);
      } catch (e) {
        issue(['capabilities', i, 'request', 'path'], (e as Error).message);
      }
      check(['capabilities', i, 'request', 'query'], c.request.query);
      check(['capabilities', i, 'request', 'headers'], c.request.headers);
      check(['capabilities', i, 'request', 'body'], c.request.body);
      for (const h of Object.keys(c.request.headers ?? {})) {
        if (FORBIDDEN_HEADERS.has(h.toLowerCase()))
          issue(['capabilities', i, 'request', 'headers', h], 'forbidden header');
      }
    });
  });

export type ConnectorManifest = z.infer<typeof ConnectorManifestSchema>;

/** Effective pricing of a capability (capability overrides connector defaults). */
export function effectivePricing(m: ConnectorManifest, c: CapabilityManifest): Pricing {
  return PricingSchema.parse({ ...(m.pricing ?? {}), ...(c.pricing ?? {}) });
}

export function isFreeCapability(p: Pricing): boolean {
  return (
    p.upstream_per_call_micros === 0 &&
    p.platform_fee_micros === 0 &&
    (p.seller_per_call_micros ?? 0) === 0 &&
    !p.per_unit
  );
}
