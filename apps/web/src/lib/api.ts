/**
 * Control-plane API client. The session lives in an httpOnly cookie on the API host (OMCP-808): the
 * SPA never sees the token, only the user/org info returned by /v1/me.
 */
import { reactive } from 'vue';

/** Runtime config written by the web container at start (`/config.js`, OMCP-1103). */
interface RuntimeConfig {
  apiUrl?: string;
  gatewayUrl?: string;
  demo?: boolean;
}
const runtime: RuntimeConfig =
  (globalThis as { __ONEMCP_CONFIG__?: RuntimeConfig }).__ONEMCP_CONFIG__ ?? {};

export const API_URL =
  runtime.apiUrl || (import.meta.env.VITE_API_URL as string | undefined) || 'http://localhost:4100';
export const GATEWAY_URL =
  runtime.gatewayUrl ||
  (import.meta.env.VITE_GATEWAY_URL as string | undefined) ||
  'http://localhost:4000';
/** Demo build: prefilled demo credentials on the login page. */
export const DEMO_MODE = runtime.demo ?? import.meta.env.DEV;

export interface OrgRef {
  id: string;
  name: string;
  role: string;
  slug?: string;
}

export interface SessionInfo {
  user: {
    id: string;
    email: string;
    isPlatformAdmin: boolean;
    mfa?: boolean;
    mfaRequired?: boolean;
  } | null;
  org: OrgRef | null;
  orgs: OrgRef[];
}

export const session = reactive<SessionInfo & { loaded: boolean }>({
  user: null,
  org: null,
  orgs: [],
  loaded: false,
});

export function setSession(s: SessionInfo): void {
  Object.assign(session, { user: s.user, org: s.org, orgs: s.orgs, loaded: true });
}

function clearSession(): void {
  Object.assign(session, { user: null, org: null, orgs: [], loaded: true });
}

/** Load the session from the cookie once per page load. */
export async function restoreSession(): Promise<void> {
  if (session.loaded) return;
  try {
    setSession(await api<SessionInfo>('GET', '/v1/me'));
  } catch {
    clearSession();
  }
}

export async function logout(): Promise<void> {
  try {
    await api('POST', '/v1/auth/logout');
  } finally {
    clearSession();
  }
}

/** Headers for every dashboard request: CSRF marker + "keep the token out of the body". */
export const SESSION_HEADERS = { 'x-onemcp-csrf': '1', 'x-onemcp-client': 'web' } as const;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: 'include',
    headers: {
      ...SESSION_HEADERS,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && session.user) clearSession();
    if (res.status === 403 && err?.message?.startsWith('MFA_REQUIRED:')) {
      const { router } = await import('../router');
      if (router.currentRoute.value.path !== '/security') void router.push('/security');
    }
    throw new ApiError(res.status, err?.code ?? 'ERROR', err?.message ?? res.statusText);
  }
  return data as T;
}

export const get = <T>(p: string) => api<T>('GET', p);
export const post = <T>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});
export const put = <T>(p: string, b?: unknown) => api<T>('PUT', p, b ?? {});
export const del = <T>(p: string) => api<T>('DELETE', p);
