import { SpanStatusCode, trace, type Span } from '@opentelemetry/api';

export const tracer = trace.getTracer('onemcp-gateway', '0.1.0');

/** Run `fn` in an OTel span (no-op without an SDK). Never put payloads or secrets in attributes. */
export async function span<T>(
  name: string,
  attrs: Record<string, string | number | boolean>,
  fn: (s: Span) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes: attrs }, async (s) => {
    try {
      const r = await fn(s);
      s.setStatus({ code: SpanStatusCode.OK });
      return r;
    } catch (e) {
      s.setStatus({
        code: SpanStatusCode.ERROR,
        message: (e as { code?: string }).code ?? 'error',
      });
      throw e;
    } finally {
      s.end();
    }
  });
}

/** Start the OTel Node SDK only when an OTLP endpoint is configured. */
export async function startTracing(
  endpoint: string | undefined,
  serviceName: string,
): Promise<() => Promise<void>> {
  if (!endpoint) return async () => {};
  const [{ NodeSDK }, { OTLPTraceExporter }] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
  ]);
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }),
  });
  sdk.start();
  return () => sdk.shutdown();
}
