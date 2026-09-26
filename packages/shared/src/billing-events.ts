/** Messages on STREAMS.billing / STREAMS.events. All money fields are micro-unit strings (bigint-safe). */
export interface CaptureEvent {
  type: 'capture';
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

export interface AuditEventMessage {
  type: 'audit';
  orgId: string | null;
  actor: string;
  action: string;
  target: string | null;
  payload: Record<string, unknown>;
  at: string;
}

export type StreamEvent = CaptureEvent | UsageEventMessage | AuditEventMessage;
