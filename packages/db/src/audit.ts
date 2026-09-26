import { canonicalJson, sha256Hex } from '@onemcp/shared';
import type { Tx } from './client.js';

export const AUDIT_GENESIS = '0'.repeat(64);

export interface AuditInput {
  orgId: string | null;
  actor: string;
  action: string;
  target?: string | null;
  payload?: Record<string, unknown>;
  at?: Date;
}

function chainHash(
  prevHash: string,
  e: {
    orgId: string | null;
    actor: string;
    action: string;
    target: string | null;
    payloadHash: string;
    createdAt: Date;
  },
): string {
  return sha256Hex(
    [
      prevHash,
      e.orgId ?? '',
      e.actor,
      e.action,
      e.target ?? '',
      e.payloadHash,
      e.createdAt.toISOString(),
    ].join('|'),
  );
}

/** Append an audit event to the global hash chain. Serialized by an advisory lock. Run inside withSystem. */
export async function appendAudit(
  tx: Tx,
  input: AuditInput,
): Promise<{ seq: bigint; hash: string }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('onemcp_audit_chain'))`;
  const last = await tx.auditEvent.findFirst({ orderBy: { seq: 'desc' }, select: { hash: true } });
  const prevHash = last?.hash ?? AUDIT_GENESIS;
  const payload = input.payload ?? {};
  const createdAt = input.at ?? new Date();
  const payloadHash = sha256Hex(canonicalJson(payload));
  const target = input.target ?? null;
  const hash = chainHash(prevHash, {
    orgId: input.orgId,
    actor: input.actor,
    action: input.action,
    target,
    payloadHash,
    createdAt,
  });
  const row = await tx.auditEvent.create({
    data: {
      orgId: input.orgId,
      actor: input.actor,
      action: input.action,
      target,
      payload: JSON.parse(canonicalJson(payload)),
      payloadHash,
      prevHash,
      hash,
      createdAt,
    },
    select: { seq: true, hash: true },
  });
  return row;
}

export interface AuditVerifyResult {
  ok: boolean;
  checked: number;
  brokenAtSeq?: bigint;
  reason?: string;
}

/** Recompute the whole chain. Detects edits, deletions (prevHash mismatch) and payload tampering. */
export async function verifyAuditChain(tx: Tx, batch = 1000): Promise<AuditVerifyResult> {
  let prevHash = AUDIT_GENESIS;
  let cursor: bigint | undefined;
  let checked = 0;
  for (;;) {
    const rows = await tx.auditEvent.findMany({
      orderBy: { seq: 'asc' },
      take: batch,
      ...(cursor !== undefined ? { where: { seq: { gt: cursor } } } : {}),
    });
    if (rows.length === 0) return { ok: true, checked };
    for (const r of rows) {
      if (r.prevHash !== prevHash)
        return { ok: false, checked, brokenAtSeq: r.seq, reason: 'prevHash mismatch' };
      if (sha256Hex(canonicalJson(r.payload)) !== r.payloadHash) {
        return { ok: false, checked, brokenAtSeq: r.seq, reason: 'payload hash mismatch' };
      }
      const expected = chainHash(prevHash, r);
      if (expected !== r.hash)
        return { ok: false, checked, brokenAtSeq: r.seq, reason: 'hash mismatch' };
      prevHash = r.hash;
      checked++;
      cursor = r.seq;
    }
  }
}
