import { z } from 'zod';

export const MfaChallenge = z
  .object({
    code: z.string().max(20).optional(),
    recoveryCode: z.string().max(30).optional(),
  })
  .refine((b) => !!b.code !== !!b.recoveryCode, 'send either code or recoveryCode');
export const MfaVerify = z
  .object({
    mfaToken: z.string().min(1).max(2000),
    code: z.string().max(20).optional(),
    recoveryCode: z.string().max(30).optional(),
  })
  .refine((b) => !!b.code !== !!b.recoveryCode, 'send either code or recoveryCode');
export const MfaEnable = z.object({ code: z.string().min(6).max(20) });
export type MfaCode = z.infer<typeof MfaChallenge>;
export interface MfaStatus {
  enabled: boolean;
  pendingSetup: boolean;
  recoveryCodesLeft: number;
}
export interface MfaSetup {
  secret: string;
  otpauthUrl: string;
}
export interface MfaPending {
  mfaRequired: true;
  mfaToken: string;
}
