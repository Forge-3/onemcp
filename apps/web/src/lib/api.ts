/** Control-plane API client (dashboard session in localStorage — MVP; move to httpOnly cookie in F8+). */
import { reactive } from 'vue';

export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:4100';
export const GATEWAY_URL =
  (import.meta.env.VITE_GATEWAY_URL as string | undefined) ?? 'http://localhost:4000';

export interface OrgRef {
  id: string;
  name: string;
  role: string;
  slug?: string;
}

export const session = reactive<{
  token: string | null;
  user: { id: string; email: string; isPlatformAdmin: boolean } | null;
  org: OrgRef | null;
  orgs: OrgRef[];
}>({ token: null, user: null, org: null, orgs: [] });

const KEY = 'onemcp.session';
try {
  const raw = localStorage.getItem(KEY);
  if (raw) Object.assign(session, JSON.parse(raw));
} catch {
  /* ignore */
}

export function setSession(s: {
  token: string;
  user: typeof session.user;
  org: OrgRef;
  orgs: OrgRef[];
}): void {
  Object.assign(session, s);
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function logout(): void {
  Object.assign(session, { token: null, user: null, org: null, orgs: [] });
  localStorage.removeItem(KEY);
}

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
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(session.token ? { authorization: `Bearer ${session.token}` } : {}),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && session.token) logout();
    throw new ApiError(res.status, err?.code ?? 'ERROR', err?.message ?? res.statusText);
  }
  return data as T;
}

export const get = <T>(p: string) => api<T>('GET', p);
export const post = <T>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});
export const put = <T>(p: string, b?: unknown) => api<T>('PUT', p, b ?? {});
export const del = <T>(p: string) => api<T>('DELETE', p);
