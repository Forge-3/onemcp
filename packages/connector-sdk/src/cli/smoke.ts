/**
 * Live connector smoke test (OMCP-1106, part of OMCP-1001): call every capability's first example
 * against the real upstream through SafeHttpClient and check that the response is 2xx, parses and that
 * `response.select` yields data. Reports metadata only (status, latency, size, shape): never payloads
 * or secrets (AGENTS.md §3).
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { SafeHttpClient } from '../egress/safe-http.js';
import { loadManifestDir } from '../manifest/load.js';
import type { CapabilityManifest, ConnectorManifest } from '../manifest/schema.js';
import { buildRequest, type CredentialSecret } from '../runtime/request.js';
import { selectPath } from '../runtime/jsonpath.js';

export type SmokeStatus = 'ok' | 'fail' | 'skip';

export interface SmokeResult {
  capability: string;
  status: SmokeStatus;
  /** Short reason for fail/skip; never contains response data or secrets. */
  reason?: string;
  httpStatus?: number;
  ms?: number;
  bytes?: number;
  /** Shape of the selected value: type plus up to 8 top-level keys / first item keys. */
  shape?: string;
}

export interface SmokeOptions {
  http?: SafeHttpClient;
  env?: NodeJS.ProcessEnv;
  /** Only capabilities whose id starts with one of these prefixes. */
  only?: string[];
  /** Pause between calls to the same provider (be gentle with free public APIs). */
  delayMs?: number;
  maxBytes?: number;
}

function platformSecret(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const upper = name.toUpperCase();
  return env[`CREDENTIAL_${upper}`] || env[`${upper}_API_KEY`] || undefined;
}

function shapeOf(v: unknown): string {
  if (Array.isArray(v)) {
    const first = v[0];
    const inner =
      first && typeof first === 'object' && !Array.isArray(first)
        ? `{${Object.keys(first).slice(0, 8).join(',')}}`
        : typeof first;
    return `array[${v.length}] of ${inner}`;
  }
  if (v && typeof v === 'object') return `{${Object.keys(v).slice(0, 8).join(',')}}`;
  return typeof v;
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function smokeCapability(
  m: ConnectorManifest,
  c: CapabilityManifest,
  opts: Required<Pick<SmokeOptions, 'http' | 'env' | 'maxBytes'>>,
  ajv: Ajv2020,
): Promise<SmokeResult> {
  const base = { capability: c.id };
  if (m.adapter !== 'http-manifest' && m.adapter !== 'openapi') {
    return { ...base, status: 'skip', reason: `adapter ${m.adapter}` };
  }
  const example = c.examples?.[0];
  if (!example) return { ...base, status: 'fail', reason: 'no example in manifest' };

  let credential: CredentialSecret | null = null;
  if (m.auth.type !== 'none' && m.auth.credential) {
    const secret = platformSecret(m.auth.credential, opts.env);
    if (secret) credential = { secret, mode: 'platform' };
    else if (!m.auth.optional) {
      return {
        ...base,
        status: 'skip',
        reason: `no key: set CREDENTIAL_${m.auth.credential.toUpperCase()}`,
      };
    }
  }

  const args = structuredClone(example);
  const validate = ajv.compile(c.input_schema);
  if (!validate(args)) {
    const e = validate.errors?.[0];
    return { ...base, status: 'fail', reason: `example invalid: ${e?.instancePath} ${e?.message}` };
  }

  let req;
  try {
    req = buildRequest(m, c, args, credential);
  } catch (e) {
    return { ...base, status: 'fail', reason: `request: ${(e as Error).message}` };
  }
  try {
    const res = await opts.http.request({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: req.body,
      allowHosts: m.egress.allow_hosts,
      timeoutMs: c.timeout_ms ?? m.defaults?.timeout_ms ?? 8000,
      maxBytes: opts.maxBytes,
    });
    const meta = { httpStatus: res.status, ms: Math.round(res.elapsedMs), bytes: res.body.length };
    if (res.status < 200 || res.status >= 300) {
      return { ...base, ...meta, status: 'fail', reason: `HTTP ${res.status}` };
    }
    const text = res.body.toString('utf8');
    let parsed: unknown = text;
    if (/json/i.test(res.headers['content-type'] ?? '') || /^\s*[[{]/.test(text)) {
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ...base, ...meta, status: 'fail', reason: 'invalid JSON' };
      }
    }
    const selected = typeof parsed === 'string' ? parsed : selectPath(parsed, c.response.select);
    if (isEmpty(selected)) {
      return {
        ...base,
        ...meta,
        status: 'fail',
        reason: `select "${c.response.select}" is empty`,
        shape: shapeOf(parsed),
      };
    }
    return { ...base, ...meta, status: 'ok', shape: shapeOf(selected) };
  } catch (e) {
    return { ...base, status: 'fail', reason: (e as Error).message.slice(0, 160) };
  }
}

export async function runSmoke(dirs: string[], o: SmokeOptions = {}): Promise<SmokeResult[]> {
  const http = o.http ?? new SafeHttpClient({ userAgent: 'onemcp-smoke/1' });
  const env = o.env ?? process.env;
  const maxBytes = o.maxBytes ?? 5 * 1024 * 1024;
  const ajv = new Ajv2020({ strict: false, useDefaults: true, coerceTypes: true });
  const results: SmokeResult[] = [];
  for (const dir of dirs) {
    const loaded = await loadManifestDir(dir);
    if (!loaded.ok) {
      const i = loaded.issues[0];
      results.push({
        capability: dir,
        status: 'fail',
        reason: `manifest invalid: ${i?.path} ${i?.message}`,
      });
      continue;
    }
    const m = loaded.manifest;
    let first = true;
    for (const c of m.capabilities) {
      if (o.only?.length && !o.only.some((p) => c.id.startsWith(p))) continue;
      if (!first && o.delayMs) await sleep(o.delayMs);
      first = false;
      results.push(await smokeCapability(m, c, { http, env, maxBytes }, ajv));
    }
  }
  return results;
}
