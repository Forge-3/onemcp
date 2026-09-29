/** Messages on STREAMS.billing / STREAMS.events. All money fields are micro-unit strings (bigint-safe). */
export interface ReserveEvent {
  type: 'reserve';
  reservationId: string;
  orgId: string;
  keyId: string | null;
  capabilityId: string;
  amountMicros: string;
  idempotencyKey: string | null;
  expiresAt: string;
  at: string;
}

export interface ReleaseEvent {
  type: 'release';
  reservationId: string;
  orgId: string;
  reason: 'upstream_error' | 'expired' | 'client_error' | 'cancelled';
  at: string;
}

export interface CaptureEvent {
  type: 'capture';
  reservationId: string | null;
  txKey: string;
  orgId: string;
  keyId: string | null;
  capabilityId: string;
  providerSlug: string;
  mode: 'prepaid' | 'postpaid';
  totalMicros: string;
  upstreamMicros: string;
  markupMicros: string;
  at: string;
}

export interface UsageEventMessage {
  type: 'usage';
  id: string;
  orgId: string;
  keyId: string | null;
  capabilityId: string;
  providerSlug: string;
  status: 'ok' | 'error';
  errorCode: string | null;
  latencyMs: number;
  upstreamLatencyMs: number | null;
  costMicros: string;
  cached: boolean;
  credentialMode: 'platform' | 'byok' | 'none';
  responseBytes: number;
  correlationId: string;
  at: string;
}

/**
 * One `onemcp_search` (OMCP-1302). `queryNorm` is the scrubbed text (`scrubQuery`) and `queryHash` a hash
 * of its normalized tokens; both are null when the org opted out of text analytics. The raw relevance
 * signals are kept next to the derived `weak` flag so thresholds can be retuned later.
 */
export interface SearchEventMessage {
  type: 'search';
  id: string;
  orgId: string;
  keyId: string | null;
  queryNorm: string | null;
  queryHash: string | null;
  resultCount: number;
  /** Capability ids returned, in order (position = index + 1): the "impressions" of the search console. */
  results: string[];
  topId: string | null;
  topBm25: number;
  topCosine: number;
  lexicalHits: number;
  /** The agent or the org policy narrowed the search, so an empty result is not a catalog gap. */
  filtered: boolean;
  weak: boolean;
  latencyMs: number;
  model: string;
  at: string;
}

export interface AuditEventMessage {
  type: 'audit';
  orgId: string | null;
  actor: string;
  action: string;
  target: string | null;
  payload: Record<string, unknown>;
  at: string;
}

export interface KeyUsedEvent {
  type: 'key_used';
  keyId: string;
  orgId: string;
  at: string;
}

export type BillingStreamEvent = ReserveEvent | CaptureEvent | ReleaseEvent;
export type StreamEvent =
  BillingStreamEvent | UsageEventMessage | SearchEventMessage | AuditEventMessage | KeyUsedEvent;
