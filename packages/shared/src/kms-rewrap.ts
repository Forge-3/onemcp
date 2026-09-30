import type { KmsProvider } from './kms.js';

export interface StoredWrappedKey {
  id: string;
  kmsProvider: string;
  kmsKeyId: string;
  dekWrapped: Uint8Array;
}

export interface RewrapResult {
  scanned: number;
  rewrapped: number;
  /** Already wrapped by the target KEK. */
  alreadyCurrent: number;
  /** id + a short reason; never key material. */
  failed: { id: string; reason: string }[];
}

/**
 * Moves stored data keys to a new KEK (OMCP-505): unwrap with whatever wrapped them, wrap with `kms`. `kms` is
 * expected to be a `FallbackKms` (target as primary, the old KEK as legacy) so both directions work.
 *
 * Safe to interrupt and to re-run: rows already on the target KEK are skipped, and a row is only saved after the
 * NEW wrapped key has been unwrapped again and compared with the original. A failure on one row never stops the
 * others and never carries key material in its message. With `dryRun` nothing is written.
 */
export async function rewrapSecrets(opts: {
  kms: KmsProvider;
  rows: Iterable<StoredWrappedKey> | AsyncIterable<StoredWrappedKey>;
  save: (
    id: string,
    next: { dekWrapped: Buffer; kmsProvider: string; kmsKeyId: string },
  ) => Promise<void>;
  dryRun?: boolean;
}): Promise<RewrapResult> {
  const out: RewrapResult = { scanned: 0, rewrapped: 0, alreadyCurrent: 0, failed: [] };
  for await (const row of opts.rows) {
    out.scanned++;
    if (row.kmsProvider === opts.kms.name && row.kmsKeyId === opts.kms.keyId) {
      out.alreadyCurrent++;
      continue;
    }
    let dek: Buffer | null = null;
    let check: Buffer | null = null;
    try {
      dek = await opts.kms.unwrapKey(Buffer.from(row.dekWrapped), row.kmsKeyId);
      const wrapped = await opts.kms.wrapKey(dek);
      check = await opts.kms.unwrapKey(wrapped, opts.kms.keyId);
      if (!check.equals(dek)) throw new Error('re-wrapped key does not round-trip');
      if (!opts.dryRun)
        await opts.save(row.id, {
          dekWrapped: wrapped,
          kmsProvider: opts.kms.name,
          kmsKeyId: opts.kms.keyId,
        });
      out.rewrapped++;
    } catch (e) {
      const m = (e as Error).message;
      out.failed.push({
        id: row.id,
        reason: /^(Unknown KEK|Vault transit|re-wrapped)/.test(m)
          ? m.slice(0, 120)
          : 'unwrap or wrap failed',
      });
    } finally {
      dek?.fill(0);
      check?.fill(0);
    }
  }
  return out;
}
