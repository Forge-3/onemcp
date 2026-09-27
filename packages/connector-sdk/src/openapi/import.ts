import { stringify as toYaml } from 'yaml';
import { parseManifestYaml, validateManifest, type ValidationIssue } from '../manifest/load.js';
import type { ConnectorManifest } from '../manifest/schema.js';

type Json = Record<string, unknown>;

export interface ImportOptions {
  provider: string;
  providerName?: string;
  baseUrl?: string;
  methods?: string[];
  maxOperations?: number;
  include?: RegExp;
}

export interface ImportResult {
  manifest: Record<string, unknown>;
  yaml: string;
  warnings: string[];
  issues: ValidationIssue[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

export function snake(s: string): string {
  return (
    s
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase()
      .replace(/^(\d)/, 'n$1')
      .slice(0, 48) || 'op'
  );
}

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Resolve local `$ref`s (`#/components/...`). Cycles are cut to `{ type: 'object' }`. */
export function resolveRefs(root: Json, node: unknown, stack: string[] = [], depth = 0): unknown {
  if (depth > 40) return { type: 'object' };
  if (Array.isArray(node)) return node.map((n) => resolveRefs(root, n, stack, depth + 1));
  if (!isObj(node)) return node;
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (!ref.startsWith('#/'))
      return { type: 'object', description: `external $ref not supported: ${ref}` };
    if (stack.includes(ref)) return { type: 'object' };
    let target: unknown = root;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      target = isObj(target) ? target[key] : undefined;
    }
    const { $ref: _r, ...siblings } = node;
    const resolved = resolveRefs(root, target ?? { type: 'object' }, [...stack, ref], depth + 1);
    return isObj(resolved) ? { ...resolved, ...siblings } : resolved;
  }
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) out[k] = resolveRefs(root, v, stack, depth + 1);
  return out;
}

function firstSentence(s: string | undefined): string {
  if (!s) return '';
  const clean = s
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const m = /^(.{10,}?[.!?])(\s|$)/.exec(clean);
  return (m ? m[1]! : clean).slice(0, 160);
}

function cleanSchema(s: unknown): Json {
  if (!isObj(s)) return { type: 'string' };
  const allowed = [
    'type',
    'description',
    'enum',
    'default',
    'format',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'pattern',
    'items',
    'properties',
    'required',
    'additionalProperties',
  ];
  const out: Json = {};
  for (const k of allowed) if (k in s) out[k] = s[k];
  if (typeof out.description === 'string')
    out.description = firstSentence(out.description) || undefined;
  if (out.description === undefined) delete out.description;
  if (isObj(out.items)) out.items = cleanSchema(out.items);
  if (isObj(out.properties)) {
    const props: Json = {};
    for (const [k, v] of Object.entries(out.properties)) props[k] = cleanSchema(v);
    out.properties = props;
  }
  if (!out.type && !out.properties) out.type = 'string';
  if (out.type === 'integer' && typeof out.default === 'string') delete out.default;
  return out;
}

function outputHint(schema: unknown, depth = 0): string {
  if (!isObj(schema) || depth > 2) return '…';
  if (schema.type === 'array') return `[${outputHint(schema.items, depth + 1)}]`;
  if (isObj(schema.properties)) {
    const keys = Object.keys(schema.properties).slice(0, 8);
    const inner = keys
      .map((k) => `${k}: ${outputHint((schema.properties as Json)[k], depth + 1)}`)
      .join(', ');
    return `{ ${inner}${Object.keys(schema.properties).length > 8 ? ', …' : ''} }`;
  }
  if (isObj(schema.additionalProperties))
    return `{ <key>: ${outputHint(schema.additionalProperties, depth + 1)} }`;
  return typeof schema.type === 'string' ? schema.type : 'object';
}

/** Generate a connector manifest (adapter `openapi`) from an OpenAPI 3.x document. */
export function importOpenApi(spec: Json, opts: ImportOptions): ImportResult {
  const warnings: string[] = [];
  if (typeof spec.openapi !== 'string' || !spec.openapi.startsWith('3.')) {
    throw new Error('Only OpenAPI 3.x documents are supported');
  }
  const doc = resolveRefs(spec, spec) as Json;
  const info = (doc.info ?? {}) as Json;
  const servers = (doc.servers ?? []) as Json[];
  const baseUrl =
    opts.baseUrl ?? (typeof servers[0]?.url === 'string' ? servers[0].url : undefined);
  if (!baseUrl || !/^https?:\/\//.test(baseUrl))
    throw new Error('No absolute server URL; pass --base-url');
  const host = new URL(baseUrl).hostname;
  const slug = opts.provider;

  // Auth from the first security scheme.
  let auth: Json = { type: 'none' };
  const schemes = ((doc.components as Json | undefined)?.securitySchemes ?? {}) as Record<
    string,
    Json
  >;
  const firstScheme = Object.values(schemes)[0];
  if (firstScheme) {
    if (
      firstScheme.type === 'apiKey' &&
      (firstScheme.in === 'header' || firstScheme.in === 'query')
    ) {
      auth = { type: firstScheme.in, name: firstScheme.name, credential: slug, byok: 'allowed' };
    } else if (firstScheme.type === 'http' && firstScheme.scheme === 'bearer') {
      auth = { type: 'bearer', credential: slug, byok: 'allowed' };
    } else if (firstScheme.type === 'http' && firstScheme.scheme === 'basic') {
      auth = { type: 'basic', credential: slug, byok: 'allowed' };
    } else {
      warnings.push(`Unsupported security scheme ${String(firstScheme.type)}; set auth manually`);
    }
  }

  const methods = (opts.methods ?? ['GET']).map((m) => m.toLowerCase());
  const ids = new Set<string>();
  const capabilities: Json[] = [];
  const paths = (doc.paths ?? {}) as Record<string, Json>;

  for (const [path, item] of Object.entries(paths)) {
    if (opts.include && !opts.include.test(path)) continue;
    for (const method of METHODS) {
      if (!methods.includes(method)) continue;
      const op = item[method] as Json | undefined;
      if (!op) continue;
      if (capabilities.length >= (opts.maxOperations ?? 200)) {
        warnings.push('maxOperations reached; remaining operations skipped');
        break;
      }
      const segs = path.split('/').filter((s) => s && !s.startsWith('{'));
      const tags = ((op.tags as string[] | undefined) ?? []).map(snake);
      const group = snake(tags[0] ?? segs[0] ?? 'api').slice(0, 24);
      let action = snake(
        (op.operationId as string | undefined) ??
          `${method}_${segs.slice(1).join('_') || segs[0] || 'root'}`,
      );
      if (action.startsWith(`${group}_`)) action = action.slice(group.length + 1) || action;
      let id = `${slug}.${group}.${action}`;
      for (let n = 2; ids.has(id); n++) id = `${slug}.${group}.${action}_${n}`;
      ids.add(id);

      const properties: Json = {};
      const required: string[] = [];
      const query: Record<string, string> = {};
      const headers: Record<string, string> = {};
      let tplPath = path;
      const params = [
        ...((item.parameters as Json[] | undefined) ?? []),
        ...((op.parameters as Json[] | undefined) ?? []),
      ];
      for (const p of params) {
        const name = String(p.name ?? '');
        if (!name || p.in === 'cookie') continue;
        if (auth.type !== 'none' && name === auth.name) continue;
        const arg = snake(name);
        const schema = cleanSchema(p.schema);
        if (p.description && !schema.description)
          schema.description = firstSentence(String(p.description));
        properties[arg] = schema;
        if (p.required) required.push(arg);
        if (p.in === 'path') tplPath = tplPath.replace(`{${name}}`, `{{args.${arg}}}`);
        else if (p.in === 'query') query[name] = `{{args.${arg}}}`;
        else if (p.in === 'header') headers[name] = `{{args.${arg}}}`;
      }
      let body: unknown;
      const rb = (op.requestBody as Json | undefined)?.content as Json | undefined;
      const jsonBody = rb?.['application/json'] as Json | undefined;
      if (jsonBody) {
        properties.body = cleanSchema(jsonBody.schema);
        if ((op.requestBody as Json).required) required.push('body');
        body = '{{args.body}}';
      }
      const okResp = ((op.responses as Json | undefined)?.['200'] ??
        (op.responses as Json | undefined)?.['201']) as Json | undefined;
      const okSchema = (
        (okResp?.content as Json | undefined)?.['application/json'] as Json | undefined
      )?.schema;

      const opSummary = typeof op.summary === 'string' ? op.summary : '';
      let summary = firstSentence(opSummary) || firstSentence(op.description as string | undefined);
      if (summary.length < 10)
        summary = `${method.toUpperCase()} ${path} on ${opts.providerName ?? slug}`.slice(0, 160);
      const title = (opSummary || action.replace(/_/g, ' ')).replace(/\s+/g, ' ').slice(0, 80);

      const request: Json = { method: method.toUpperCase(), path: tplPath };
      if (Object.keys(query).length) request.query = query;
      if (Object.keys(headers).length) request.headers = headers;
      if (body !== undefined) request.body = body;

      capabilities.push({
        id,
        title,
        summary,
        tags: [...new Set([...tags, ...segs.map(snake)])].slice(0, 8),
        request,
        input_schema: { type: 'object', ...(required.length ? { required } : {}), properties },
        response: { select: '$', output_hint: outputHint(okSchema).slice(0, 300) },
      });
    }
  }

  const manifest: Json = {
    schema: 'onemcp/connector@1',
    provider: {
      slug,
      name: opts.providerName ?? (typeof info.title === 'string' ? info.title.slice(0, 80) : slug),
      trust_tier: 'community',
    },
    adapter: 'openapi',
    base_url: baseUrl,
    egress: { allow_hosts: [host] },
    auth,
    defaults: { timeout_ms: 8000, cache_ttl_s: 0 },
    legal: {
      resale_approved: false,
      notes: 'Generated by import-openapi. Review ToS before publishing.',
    },
    capabilities,
  };
  const yaml = `# Generated by onemcp-connector import-openapi — review summaries before publishing.\n${toYaml(manifest, { lineWidth: 120 })}`;
  const v = validateManifest(parseManifestYaml(yaml));
  return { manifest, yaml, warnings, issues: v.ok ? [] : v.issues };
}

export type { ConnectorManifest };
