const cache = new Map<string, RegExp>();

/** Capability glob: `*` matches any run of characters (including dots). Exact match otherwise. */
export function globToRegExp(pattern: string): RegExp {
  let re = cache.get(pattern);
  if (!re) {
    const body = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    re = new RegExp(`^${body}$`);
    if (cache.size > 5000) cache.clear();
    cache.set(pattern, re);
  }
  return re;
}

export function matchesGlob(pattern: string, value: string): boolean {
  return globToRegExp(pattern).test(value);
}

export function matchesAny(patterns: readonly string[], value: string): boolean {
  return patterns.some((p) => matchesGlob(p, value));
}

/**
 * Scope check. Scopes: `*` (all), `search`, `describe`, `balance`, `call` (any capability),
 * `call:<glob>` (e.g. `call:coingecko.*`).
 */
export function hasScope(
  scopes: readonly string[],
  action: string,
  capabilityId?: string,
): boolean {
  for (const s of scopes) {
    if (s === '*' || s === action) return true;
    if (
      capabilityId &&
      s.startsWith(`${action}:`) &&
      matchesGlob(s.slice(action.length + 1), capabilityId)
    ) {
      return true;
    }
  }
  return false;
}

export interface OrgPolicyRules {
  allow: readonly string[];
  deny: readonly string[];
}

/** Org allow/deny: deny wins; non-empty allow list means "only these". */
export function isAllowedByPolicy(
  policy: OrgPolicyRules | null | undefined,
  capabilityId: string,
): boolean {
  if (!policy) return true;
  if (matchesAny(policy.deny, capabilityId)) return false;
  if (policy.allow.length > 0) return matchesAny(policy.allow, capabilityId);
  return true;
}
