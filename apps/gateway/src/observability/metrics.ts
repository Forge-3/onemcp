import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export type Stage =
  | 'auth'
  | 'search'
  | 'validate'
  | 'ratelimit'
  | 'reserve'
  | 'cache'
  | 'upstream'
  | 'shape'
  | 'capture'
  | 'total';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly stage = new Histogram({
    name: 'onemcp_gateway_stage_duration_seconds',
    help: 'Latency per gateway stage',
    labelNames: ['stage', 'tool'] as const,
    buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });
  readonly calls = new Counter({
    name: 'onemcp_gateway_tool_calls_total',
    help: 'Meta-tool calls by tool and result code',
    labelNames: ['tool', 'code'] as const,
    registers: [this.registry],
  });
  readonly searches = new Counter({
    name: 'onemcp_search_total',
    help: 'onemcp_search calls by outcome (hit, weak = probably not covered, empty)',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });
  readonly upstream = new Histogram({
    name: 'onemcp_gateway_upstream_duration_seconds',
    help: 'Upstream latency per provider',
    labelNames: ['provider', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [this.registry],
  });
  readonly cacheHits = new Counter({
    name: 'onemcp_gateway_cache_total',
    help: 'Response cache lookups',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'onemcp_gateway_' });
  }

  time<T>(stage: Stage, tool: string, fn: () => Promise<T>): Promise<T> {
    const end = this.stage.startTimer({ stage, tool });
    return fn().finally(() => end());
  }
}
