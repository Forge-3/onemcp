import type { CapabilityManifest, ConnectorManifest } from '../manifest/schema.js';
import { TEMPLATE_RE, exactTemplate } from '../manifest/templates.js';

export class RequestBuildError extends Error {}

export interface BuiltRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
}

export interface CredentialSecret {
  /** Secret value (API key/token) or `user:password` for basic auth. Never logged. */
  secret: string;
  mode: 'platform' | 'byok';
}

const CRLF = /[\r\n\0]/;

function scalarToString(v: unknown, argName: string): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => ['string', 'number', 'boolean'].includes(typeof x)))
    return v.join(',');
  throw new RequestBuildError(`Argument "${argName}" must be a scalar here`);
}

/** Render a string template; returns `undefined` when an exact template refers to a missing arg. */
function renderString(
  tpl: string,
  args: Record<string, unknown>,
  encode: (s: string) => string,
): string | undefined {
  const exact = exactTemplate(tpl);
  if (exact !== null && (args[exact] === undefined || args[exact] === null)) return undefined;
  return tpl.replace(TEMPLATE_RE, (_m, name: string) => encode(scalarToString(args[name], name)));
}

function renderPathSegment(value: string): string {
  if (value === '') throw new RequestBuildError('Empty path argument');
  if (value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
    throw new RequestBuildError('Path argument contains forbidden characters');
  }
  return encodeURIComponent(value);
}

function renderBody(tpl: unknown, args: Record<string, unknown>): unknown {
  if (typeof tpl === 'string') {
    const exact = exactTemplate(tpl);
    if (exact !== null) return args[exact];
    return renderString(tpl, args, (s) => s);
  }
  if (Array.isArray(tpl)) return tpl.map((v) => renderBody(v, args)).filter((v) => v !== undefined);
  if (tpl && typeof tpl === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(tpl)) {
      const r = renderBody(v, args);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return tpl;
}

export interface PageState {
  /** Value to put in the pagination param (page number, offset or opaque upstream cursor). */
  value: string | number;
}

/**
 * Build the upstream HTTP request from the manifest. Values are encoded per location, CRLF in headers is
 * rejected, the resulting host must be allowlisted (SafeHttpClient re-checks after DNS).
 */
export function buildRequest(
  m: ConnectorManifest,
  c: CapabilityManifest,
  args: Record<string, unknown>,
  credential: CredentialSecret | null,
  page?: PageState,
): BuiltRequest {
  const req = c.request;
  if (!req) throw new RequestBuildError('Capability has no HTTP request');

  const base = new URL(c.base_url ?? m.base_url);
  const path = req.path.replace(TEMPLATE_RE, (_m, name: string) =>
    renderPathSegment(scalarToString(args[name], name)),
  );
  const basePath = base.pathname.replace(/\/$/, '');
  const url = new URL(base.origin);
  url.pathname = `${basePath}${path}`;
  for (const [k, v] of new URLSearchParams(base.search)) url.searchParams.set(k, v);

  for (const [k, tpl] of Object.entries(req.query ?? {})) {
    const v = renderString(tpl, args, (s) => s);
    if (v !== undefined && v !== '') url.searchParams.set(k, v);
  }

  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [k, tpl] of Object.entries(req.headers ?? {})) {
    const v = renderString(tpl, args, (s) => s);
    if (v === undefined) continue;
    if (CRLF.test(v) || CRLF.test(k))
      throw new RequestBuildError('Header values must not contain CR/LF');
    headers[k.toLowerCase()] = v;
  }

  if (c.pagination && page) url.searchParams.set(c.pagination.param, String(page.value));

  let body: string | undefined;
  if (req.body !== undefined && req.method !== 'GET') {
    body = JSON.stringify(renderBody(req.body, args));
    headers['content-type'] = 'application/json';
  }

  applyAuth(m, url, headers, credential);

  if (url.hostname !== base.hostname || !m.egress.allow_hosts.includes(url.hostname)) {
    throw new RequestBuildError('Resolved host is not allowlisted');
  }
  return { method: req.method, url, headers, body };
}

function applyAuth(
  m: ConnectorManifest,
  url: URL,
  headers: Record<string, string>,
  cred: CredentialSecret | null,
): void {
  const a = m.auth;
  if (a.type === 'none') return;
  if (!cred) {
    if (a.optional) return;
    throw new RequestBuildError('Missing credential');
  }
  if (CRLF.test(cred.secret)) throw new RequestBuildError('Invalid credential format');
  switch (a.type) {
    case 'header':
      headers[a.name!.toLowerCase()] = `${a.prefix ?? ''}${cred.secret}`;
      return;
    case 'query':
      url.searchParams.set(a.name!, cred.secret);
      return;
    case 'bearer':
      headers.authorization = `Bearer ${cred.secret}`;
      return;
    case 'basic':
      headers.authorization = `Basic ${Buffer.from(cred.secret).toString('base64')}`;
      return;
    default:
      throw new RequestBuildError(`auth.type ${a.type} is not supported yet`);
  }
}

/** Redact credentials from a URL for logs. */
export function redactUrl(m: ConnectorManifest, url: URL): string {
  const u = new URL(url);
  if (m.auth.type === 'query' && m.auth.name && u.searchParams.has(m.auth.name))
    u.searchParams.set(m.auth.name, '[redacted]');
  return `${u.origin}${u.pathname}`;
}
