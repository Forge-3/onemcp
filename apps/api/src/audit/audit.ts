import { appendAudit, type Tx } from '@onemcp/db';
import type { SessionClaims } from '../identity/jwt.service.js';

/** Audit a control-plane action (inside the same system transaction as the change). */
export function auditAction(
  tx: Tx,
  s: SessionClaims | null,
  action: string,
  target: string | null,
  payload: Record<string, unknown> = {},
) {
  return appendAudit(tx, {
    orgId: s?.orgId ?? null,
    actor: s ? `user:${s.userId}` : 'system',
    action,
    target,
    payload,
  });
}
