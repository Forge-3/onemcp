import { productionConfigIssues } from '@onemcp/shared';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** Gateway ENV (validated at startup, fail fast). */
export const GatewayEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    GATEWAY_HOST: z.string().default('0.0.0.0'),
    GATEWAY_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
    GATEWAY_PUBLIC_URL: z.url().default('http://localhost:4000'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    API_KEY_PEPPER: z.string().min(16, 'API_KEY_PEPPER must be ≥ 16 chars'),
    API_INTERNAL_URL: z.url().default('http://localhost:4100'),
    API_PUBLIC_URL: z.url().default('http://localhost:4100'),
    /** Static dev key (F2 temporary auth); ignored in production. */
    GATEWAY_DEV_API_KEY: z.string().optional(),
    GATEWAY_DEV_ORG_SLUG: z.string().default('demo'),
    GATEWAY_UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(10_000),
    GATEWAY_MAX_UPSTREAM_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .default(5 * 1024 * 1024),
    GATEWAY_ORG_RPS: z.coerce.number().min(0.1).default(20),
    GATEWAY_KEY_RPS: z.coerce.number().min(0.1).default(10),
    GATEWAY_RESERVATION_TTL_MS: z.coerce.number().int().min(1000).default(60_000),
    EGRESS_ALLOW_HTTP: bool,
    /** host:port pairs allowed to resolve to private IPs (local mocks). Refused in production. */
    EGRESS_ALLOW_PRIVATE: z.string().default(''),
    EGRESS_PROXY_URL: z.string().optional(),
    KMS_PROVIDER: z.string().default('local'),
    KMS_LOCAL_MASTER_KEY: z.string().optional(),
    /** KMS_PROVIDER=vault: HashiCorp Vault Transit (the KEK stays in Vault). */
    VAULT_ADDR: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    VAULT_TOKEN: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    VAULT_TRANSIT_KEY: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    VAULT_TRANSIT_MOUNT: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    VAULT_NAMESPACE: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    EMBEDDINGS_PROVIDER: z.enum(['auto', 'onnx', 'hash']).default('auto'),
    EMBEDDINGS_MODEL: z.string().default('Xenova/bge-small-en-v1.5'),
    EMBEDDINGS_CACHE_DIR: z.string().default('./models'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
    METRICS_TOKEN: z.string().optional(),
    AUTH_ISSUER: z.string().optional(),
    WEB_PUBLIC_URL: z.url().default('http://localhost:3000'),
    /** Extra browser origins allowed to call /mcp (comma-separated). Fail-closed. */
    GATEWAY_CORS_ORIGINS: z.string().default(''),
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV === 'production') {
      if (e.EGRESS_ALLOW_PRIVATE)
        ctx.addIssue({
          code: 'custom',
          path: ['EGRESS_ALLOW_PRIVATE'],
          message: 'forbidden in production',
        });
      if (e.EGRESS_ALLOW_HTTP)
        ctx.addIssue({
          code: 'custom',
          path: ['EGRESS_ALLOW_HTTP'],
          message: 'forbidden in production',
        });
      const issues = productionConfigIssues({
        secrets: { API_KEY_PEPPER: e.API_KEY_PEPPER },
        publicUrls: {
          GATEWAY_PUBLIC_URL: e.GATEWAY_PUBLIC_URL,
          API_PUBLIC_URL: e.API_PUBLIC_URL,
          WEB_PUBLIC_URL: e.WEB_PUBLIC_URL,
          AUTH_ISSUER: e.AUTH_ISSUER,
        },
        kmsProvider: e.KMS_PROVIDER,
        kmsLocalMasterKey: e.KMS_LOCAL_MASTER_KEY,
        vault: { addr: e.VAULT_ADDR, token: e.VAULT_TOKEN },
      });
      for (const i of issues) ctx.addIssue({ code: 'custom', path: [i.path], message: i.message });
    }
  });

export type GatewayConfig = z.infer<typeof GatewayEnvSchema>;
export const CONFIG = Symbol('GATEWAY_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const r = GatewayEnvSchema.safeParse(env);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid gateway configuration:\n${msg}`);
  }
  return r.data;
}
