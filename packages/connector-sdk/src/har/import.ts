import { stringify as toYaml } from 'yaml';
import { parseManifestYaml, validateManifest, type ValidationIssue } from '../manifest/load.js';
import { snake } from '../openapi/import.js';

/**
 * HAR → http-manifest (OMCP-702, deterministic part): turns a browser recording of an undocumented JSON
 * API into a draft manifest. Id-like path segments become path args, query keys become args, auth
 * headers/query keys become `auth` (their values are NEVER copied into the manifest).
 */
interface HarEntry {
  request: {
    method: string;
    url: string;
    headers?: { name: string; value: string }[];
    postData?: { mimeType?: string; text?: string };
  };
  response: { status: number; content?: { mimeType?: string; text?: string; encoding?: string } };
}

export interface HarImportOptions {
  provider: string;
  providerName?: string;
  host?: string;
}

export interface HarImportResult {
  yaml: string;
  manifest: Record<string, unknown>;
  warnings: string[];
  issues: ValidationIssue[];
}

const AUTH_HEADERS = /^(authorization|x-api-key|api-key|x-auth-token|x-access-token|.*-api-key)$/i;
const AUTH_QUERY = /^(api_?key|apikey|key|token|access_token|auth)$/i;
const SKIP_EXT = /\.(js|css|png|jpe?g|gif|svg|ico|woff2?|ttf|map|html?)$/i;

function isIdSegment(s: string): boolean {
  return (
    /^\d+$/.test(s) ||
    /^0x[0-9a-f]+$/i.test(s) ||
    /^[0-9a-f]{16,}$/i.test(s) ||
    /^[0-9a-f-]{36}$/i.test(s)
  );
}

function hint(v: unknown, depth = 0): string {
  if (depth > 2) return '…';
  if (Array.isArray(v)) return `[${v.length ? hint(v[0], depth + 1) : '…'}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).slice(0, 8);
    return `{ ${keys.map((k) => `${k}: ${hint((v as Record<string, unknown>)[k], depth + 1)}`).join(', ')} }`;
  }
  return v === null ? 'null' : typeof v;
}

export function importHar(har: unknown, opts: HarImportOptions): HarImportResult {
  const warnings: string[] = [];
  const entries = ((har as { log?: { entries?: HarEntry[] } }).log?.entries ?? []).filter((e) => {
    const mime = e.response.content?.mimeType ?? '';
    return (
      e.response.status >= 200 &&
      e.response.status < 300 &&
      /json/.test(mime) &&
      !SKIP_EXT.test(new URL(e.request.url).pathname)
    );
  });
  if (entries.length === 0) throw new Error('No successful JSON requests in HAR');
  const host = opts.host ?? new URL(entries[0]!.request.url).hostname;
  const scoped = entries.filter((e) => new URL(e.request.url).hostname === host);

  let auth: Record<string, unknown> = { type: 'none' };
  const groups = new Map<string, { method: string; segs: string[]; samples: HarEntry[] }>();
  for (const e of scoped) {
    const u = new URL(e.request.url);
    for (const h of e.request.headers ?? []) {
      if (AUTH_HEADERS.test(h.name) && auth.type === 'none') {
        auth =
          /^authorization$/i.test(h.name) && /^bearer /i.test(h.value)
            ? { type: 'bearer', credential: opts.provider, byok: 'required' }
            : {
                type: 'header',
                name: h.name.toLowerCase(),
                credential: opts.provider,
                byok: 'required',
              };
      }
    }
    for (const k of u.searchParams.keys()) {
      if (AUTH_QUERY.test(k) && auth.type === 'none')
        auth = { type: 'query', name: k, credential: opts.provider, byok: 'required' };
    }
    const segs = u.pathname
      .split('/')
      .filter(Boolean)
      .map((s) => (isIdSegment(s) ? '{id}' : s));
    const key = `${e.request.method} /${segs.join('/')}`;
    const g = groups.get(key) ?? { method: e.request.method, segs, samples: [] };
    g.samples.push(e);
    groups.set(key, g);
  }

  const capabilities: Record<string, unknown>[] = [];
  const ids = new Set<string>();
  for (const g of groups.values()) {
    const staticSegs = g.segs.filter((s) => s !== '{id}');
    const group = snake(staticSegs[0] ?? 'api').slice(0, 24);
    let action = snake(
      `${g.method === 'GET' ? '' : `${g.method}_`}${staticSegs.slice(1).join('_') || 'get'}`,
    );
    let id = `${opts.provider}.${group}.${action}`;
    for (let n = 2; ids.has(id); n++) id = `${opts.provider}.${group}.${action}_${n}`;
    ids.add(id);
    action = id.split('.')[2]!;

    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    let idx = 0;
    const path = `/${g.segs
      .map((s) => {
        if (s !== '{id}') return s;
        const arg = idx === 0 ? 'id' : `id${idx + 1}`;
        idx++;
        properties[arg] = { type: 'string', description: 'Path identifier (from recording)' };
        required.push(arg);
        return `{{args.${arg}}}`;
      })
      .join('/')}`;

    const query: Record<string, string> = {};
    const counts = new Map<string, number>();
    for (const s of g.samples)
      for (const k of new Set(new URL(s.request.url).searchParams.keys()))
        counts.set(k, (counts.get(k) ?? 0) + 1);
    for (const [k, n] of counts) {
      if (auth.type === 'query' && auth.name === k) continue;
      const arg = snake(k);
      const example = new URL(g.samples[0]!.request.url).searchParams.get(k);
      properties[arg] = {
        type: 'string',
        description: `Query "${k}"${example && example.length < 40 ? `, e.g. ${example}` : ''}`,
      };
      if (n === g.samples.length) required.push(arg);
      query[k] = `{{args.${arg}}}`;
    }
    let body: unknown;
    const post = g.samples[0]!.request.postData;
    if (post?.text && /json/.test(post.mimeType ?? '')) {
      properties.body = { type: 'object', description: 'JSON request body' };
      required.push('body');
      body = '{{args.body}}';
    }
    let sample: unknown;
    try {
      const c = g.samples[0]!.response.content;
      sample = c?.text
        ? JSON.parse(
            c.encoding === 'base64' ? Buffer.from(c.text, 'base64').toString('utf8') : c.text,
          )
        : undefined;
    } catch {
      warnings.push(`${id}: response sample is not valid JSON`);
    }
    const request: Record<string, unknown> = { method: g.method, path };
    if (Object.keys(query).length) request.query = query;
    if (body !== undefined) request.body = body;
    capabilities.push({
      id,
      title: `${g.method} ${g.segs.join('/')}`.slice(0, 80),
      summary: `TODO: describe ${g.method} /${g.segs.join('/')} (recorded from ${host}).`.slice(
        0,
        160,
      ),
      tags: staticSegs.map(snake).slice(0, 6),
      request,
      input_schema: { type: 'object', ...(required.length ? { required } : {}), properties },
      response: { select: '$', output_hint: hint(sample).slice(0, 300) },
    });
  }
  if (auth.type !== 'none')
    warnings.push(
      'Auth detected: secrets from the recording were NOT copied; configure a credential.',
    );

  const manifest = {
    schema: 'onemcp/connector@1',
    provider: { slug: opts.provider, name: opts.providerName ?? host, trust_tier: 'experimental' },
    adapter: 'http-manifest',
    base_url: `https://${host}`,
    egress: { allow_hosts: [host] },
    auth,
    defaults: { timeout_ms: 8000, cache_ttl_s: 0 },
    legal: {
      resale_approved: false,
      notes: 'Generated from HAR. Check ToS / database rights before publishing.',
    },
    capabilities,
  };
  const yaml = `# Generated by onemcp-connector import-har — edit summaries (TODO) before review.\n${toYaml(manifest, { lineWidth: 120 })}`;
  const v = validateManifest(parseManifestYaml(yaml));
  return { yaml, manifest, warnings, issues: v.ok ? [] : v.issues };
}
