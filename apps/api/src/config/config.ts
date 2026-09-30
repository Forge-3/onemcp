import { productionConfigIssues } from '@onemcp/shared';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

export const ApiEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    API_HOST: z.string().default('0.0.0.0'),
    API_PORT: z.coerce.number().int().min(0).max(65535).default(4100),
    API_PUBLIC_URL: z.url().default('http://localhost:4100'),
    WEB_PUBLIC_URL: z.url().default('http://localhost:3000'),
    GATEWAY_PUBLIC_URL: z.url().default('http://localhost:4000'),
    /** Extra CORS origins (comma-separated). CORS is fail-closed: only WEB_PUBLIC_URL + these. */
    CORS_ORIGINS: z.string().default(''),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    AUTH_JWT_SECRET: z.string().min(32, 'AUTH_JWT_SECRET must be ≥ 32 chars'),
    AUTH_ISSUER: z.string().optional(),
    API_KEY_PEPPER: z.string().min(16),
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
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    /** Demo only: top-ups are credited immediately without Stripe. Refused in production. */
    BILLING_DEMO_TOPUP: bool,
    ALLOW_SIGNUP: z
      .enum(['true', 'false', '1', '0', ''])
      .optional()
      .transform((v) => v !== 'false' && v !== '0'),
    WORKERS_ENABLED: z
      .enum(['true', 'false', '1', '0', ''])
      .optional()
      .transform((v) => v !== 'false' && v !== '0'),
    EMBEDDINGS_PROVIDER: z.enum(['auto', 'onnx', 'hash']).default('auto'),
    EMBEDDINGS_MODEL: z.string().default('Xenova/bge-small-en-v1.5'),
    EMBEDDINGS_CACHE_DIR: z.string().default('./models'),
    ALERT_WEBHOOK_URL: z.string().optional(),
    /** Dashboard agent demo (optional). */
    ANTHROPIC_API_KEY: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    AGENT_MODEL: z.string().default('claude-opus-5'),
    /** Gateway URL reachable from the api container (defaults to GATEWAY_PUBLIC_URL). */
    GATEWAY_INTERNAL_URL: z
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    /** Max sign-up/login attempts per IP (and IP+email) per 5 minutes. */
    AUTH_THROTTLE_MAX: z.coerce.number().int().min(1).default(10),
    /**
     * Outgoing e-mail (invitations, OMCP-809). `smtp` sends through SMTP_URL; `log` writes the message,
     * link included, to the api log and exists only for local development: refused in production.
     */
    MAIL_TRANSPORT: z.enum(['smtp', 'log']).default('log'),
    /** e.g. smtps://user:pass@smtp.example.com:465 or smtp://localhost:1025. */
    SMTP_URL: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    MAIL_FROM: z.string().default('onemcp <no-reply@localhost>'),
    /** Invitations per org per hour (abuse and spam guard). */
    INVITE_MAX_PER_HOUR: z.coerce.number().int().min(1).default(20),
    /**
     * Platform admins must sign in with a second factor (TOTP, OMCP-904) to reach admin routes. Unset means
     * "on in production, off elsewhere"; `false` is refused in production.
     */
    ADMIN_MFA_REQUIRED: z
      .enum(['true', 'false', '1', '0', ''])
      .optional()
      .transform((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1')),
    /** MFA code attempts per user per 5 minutes (brute-force guard on the 6-digit code). */
    MFA_THROTTLE_MAX: z.coerce.number().int().min(1).default(5),
    /** Invitation link previews and accepts per IP per 5 minutes (brute-force guard on the token). */
    INVITE_ACCEPT_MAX_PER_5MIN: z.coerce.number().int().min(1).default(30),
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV === 'production' && e.BILLING_DEMO_TOPUP) {
      ctx.addIssue({
        code: 'custom',
        path: ['BILLING_DEMO_TOPUP'],
        message: 'forbidden in production',
      });
    }
    if (e.NODE_ENV === 'production') {
      if (e.ADMIN_MFA_REQUIRED === false)
        ctx.addIssue({
          code: 'custom',
          path: ['ADMIN_MFA_REQUIRED'],
          message: 'cannot be disabled in production',
        });
      if (e.MAIL_TRANSPORT !== 'smtp')
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_TRANSPORT'],
          message: 'must be "smtp" in production (the log transport would leak invitation links)',
        });
      else if (!e.SMTP_URL)
        ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'required in production' });
      if (/@localhost>?$/.test(e.MAIL_FROM) || !/@/.test(e.MAIL_FROM))
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_FROM'],
          message: 'must be a real sender address in production',
        });
      const issues = productionConfigIssues({
        secrets: { AUTH_JWT_SECRET: e.AUTH_JWT_SECRET, API_KEY_PEPPER: e.API_KEY_PEPPER },
        publicUrls: {
          API_PUBLIC_URL: e.API_PUBLIC_URL,
          WEB_PUBLIC_URL: e.WEB_PUBLIC_URL,
          GATEWAY_PUBLIC_URL: e.GATEWAY_PUBLIC_URL,
          AUTH_ISSUER: e.AUTH_ISSUER,
        },
        kmsProvider: e.KMS_PROVIDER,
        kmsLocalMasterKey: e.KMS_LOCAL_MASTER_KEY,
        vault: { addr: e.VAULT_ADDR, token: e.VAULT_TOKEN },
      });
      for (const i of issues) ctx.addIssue({ code: 'custom', path: [i.path], message: i.message });
    }
  });

export type ApiConfig = z.infer<typeof ApiEnvSchema>;

/** Whether platform admins need a verified second factor (on by default in production). */
export const adminMfaRequired = (cfg: Pick<ApiConfig, 'ADMIN_MFA_REQUIRED' | 'NODE_ENV'>) =>
  cfg.ADMIN_MFA_REQUIRED ?? cfg.NODE_ENV === 'production';
export const CONFIG = Symbol('API_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const r = ApiEnvSchema.safeParse(env);
  if (!r.success) {
    throw new Error(
      `Invalid api configuration:\n${r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  }
  return r.data;
}

export function issuer(c: ApiConfig): string {
  return c.AUTH_ISSUER ?? c.API_PUBLIC_URL;
}
