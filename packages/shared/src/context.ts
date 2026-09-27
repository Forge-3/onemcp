export type AuthKind = 'api_key' | 'oauth' | 'dev';

/** Per-request identity, built by gateway/api auth and passed down explicitly (never global). */
export interface RequestContext {
  orgId: string;
  keyId: string | null;
  userId: string | null;
  scopes: readonly string[];
  authKind: AuthKind;
  correlationId: string;
}

export const SCOPES = ['search', 'describe', 'call', 'balance'] as const;
export type BaseScope = (typeof SCOPES)[number];
