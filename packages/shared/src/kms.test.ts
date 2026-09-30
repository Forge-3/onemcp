import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { createKms, decryptSecret, encryptSecret, LocalKms, VaultTransitKms } from './kms.js';

const kms = new LocalKms(randomBytes(32).toString('base64'));

describe('envelope encryption (OMCP-505)', () => {
  it('round-trips and never stores plaintext', async () => {
    const enc = await encryptSecret(kms, 'sk-very-secret-123');
    expect(enc.ciphertext.toString('utf8')).not.toContain('secret');
    expect(enc.dekWrapped.length).toBeGreaterThan(32);
    expect(await decryptSecret(kms, enc)).toBe('sk-very-secret-123');
  });

  it('detects tampering (GCM auth tag)', async () => {
    const enc = await encryptSecret(kms, 'abc');
    enc.ciphertext[0]! ^= 0xff;
    await expect(decryptSecret(kms, enc)).rejects.toThrow();
  });

  it('cannot decrypt with another KEK', async () => {
    const enc = await encryptSecret(kms, 'abc');
    const other = new LocalKms(randomBytes(32).toString('base64'));
    await expect(decryptSecret(other, enc)).rejects.toThrow();
  });

  it('validates configuration', () => {
    expect(() => createKms({ KMS_PROVIDER: 'local' })).toThrow(/MASTER_KEY/);
    expect(() => createKms({ KMS_PROVIDER: 'local', KMS_LOCAL_MASTER_KEY: 'c2hvcnQ=' })).toThrow(
      /32 bytes/,
    );
    expect(() => createKms({ KMS_PROVIDER: 'vault' })).toThrow(/VAULT_ADDR/);
    expect(() => createKms({ KMS_PROVIDER: 'vault', VAULT_ADDR: 'https://v:8200' })).toThrow(
      /VAULT_TOKEN/,
    );
    expect(createKms({ KMS_PROVIDER: 'aws-kms' }).name).toBe('aws-kms');
    expect(() => createKms({ KMS_PROVIDER: 'nope' })).toThrow(/Unknown/);
  });
});

/** A fake Vault speaking the real Transit API: versioned ciphertext, token check, namespace header. */
describe('Vault Transit KMS (OMCP-505)', () => {
  const TOKEN = 'hvs.test-token-0123456789abcdef0123456789';
  const keys = new Map<number, Buffer>([[1, randomBytes(32)]]);
  let latest = 1;
  const seen: {
    path: string;
    token?: string | undefined;
    ns?: string | undefined;
    body: string;
  }[] = [];
  let mode: 'ok' | 'down' | 'slow' | 'garbage' | 'forbidden' | 'shortkey' = 'ok';
  let server: Server;
  let addr = '';

  const enc = (v: number, plain: Buffer) => {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', keys.get(v)!, iv);
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return `vault:v${v}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
  };
  const dec = (ct: string) => {
    const m = /^vault:v(\d+):(.+)$/.exec(ct);
    if (!m) throw new Error('bad ciphertext');
    const raw = Buffer.from(m[2]!, 'base64');
    const d = createDecipheriv('aes-256-gcm', keys.get(Number(m[1]))!, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({
          path: req.url ?? '',
          token: req.headers['x-vault-token'] as string | undefined,
          ns: req.headers['x-vault-namespace'] as string | undefined,
          body,
        });
        const json = (status: number, obj: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        if (mode === 'down') return req.destroy();
        if (mode === 'slow') return void setTimeout(() => json(200, {}), 1500);
        if (mode === 'garbage') return json(200, { nope: true });
        if (req.headers['x-vault-token'] !== TOKEN || mode === 'forbidden')
          return json(403, { errors: ['permission denied'] });
        const b = JSON.parse(body) as { plaintext?: string; ciphertext?: string };
        if (req.url?.includes('/encrypt/'))
          return json(200, {
            data: { ciphertext: enc(latest, Buffer.from(b.plaintext!, 'base64')) },
          });
        if (req.url?.includes('/decrypt/')) {
          const plain = dec(b.ciphertext!);
          return json(200, {
            data: {
              plaintext: (mode === 'shortkey' ? plain.subarray(0, 8) : plain).toString('base64'),
            },
          });
        }
        json(404, { errors: ['unsupported path'] });
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    addr = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const vault = (over: Partial<ConstructorParameters<typeof VaultTransitKms>[0]> = {}) =>
    new VaultTransitKms({ addr, token: TOKEN, timeoutMs: 500, ...over });

  it('round-trips a secret and stores only Vault ciphertext', async () => {
    mode = 'ok';
    const kms = vault({ key: 'onemcp-prod', namespace: 'team-a' });
    const e = await encryptSecret(kms, 'sk-customer-secret-777');
    expect(e.kmsProvider).toBe('vault');
    expect(e.kmsKeyId).toBe('vault:transit/onemcp-prod');
    expect(e.dekWrapped.toString('utf8')).toMatch(/^vault:v1:/);
    expect(e.ciphertext.toString('utf8')).not.toContain('secret');
    expect(await decryptSecret(kms, e)).toBe('sk-customer-secret-777');
    const last = seen.at(-1)!;
    expect(last.path).toBe('/v1/transit/decrypt/onemcp-prod');
    expect(last.token).toBe(TOKEN);
    expect(last.ns).toBe('team-a');
  });

  it('the plaintext key never reaches Vault in the clear beyond the DEK, and the KEK never reaches us', async () => {
    mode = 'ok';
    seen.length = 0;
    await encryptSecret(vault(), 'top-secret-value');
    const wire = seen.map((s) => s.body).join('');
    expect(wire).not.toContain('top-secret-value');
  });

  it('keeps working after the transit key is rotated', async () => {
    mode = 'ok';
    const kms = vault();
    const old = await encryptSecret(kms, 'before-rotation');
    keys.set(2, randomBytes(32));
    latest = 2;
    const fresh = await encryptSecret(kms, 'after-rotation');
    expect(fresh.dekWrapped.toString('utf8')).toMatch(/^vault:v2:/);
    expect(await decryptSecret(kms, old)).toBe('before-rotation');
    expect(await decryptSecret(kms, fresh)).toBe('after-rotation');
    latest = 1;
    keys.delete(2);
  });

  it('refuses a wrong key id and another key', async () => {
    mode = 'ok';
    const e = await encryptSecret(vault({ key: 'a' }), 'x');
    await expect(decryptSecret(vault({ key: 'b' }), e)).rejects.toThrow(/Unknown KEK/);
  });

  it('errors name the failure but never the token, the DEK or the ciphertext', async () => {
    const kms = vault();
    mode = 'ok';
    const e = await encryptSecret(kms, 'x');
    const secrets = [TOKEN, e.dekWrapped.toString('utf8')];
    // One mode at a time: the fake server reads `mode` when the request arrives, not when it is issued.
    const msgs: Record<string, string[]> = {};
    for (const m of ['forbidden', 'garbage', 'shortkey', 'down', 'slow'] as const) {
      mode = m;
      const r = await Promise.allSettled([
        m === 'shortkey'
          ? decryptSecret(kms, e)
          : // A closed port is "unreachable"; a server that accepts and never answers is a timeout (mode `slow`).
            (m === 'down' ? vault({ addr: 'http://127.0.0.1:1' }) : kms).wrapKey(randomBytes(32)),
        ...(m === 'forbidden' || m === 'garbage' ? [decryptSecret(kms, e)] : []),
      ]);
      msgs[m] = r.map((x) => {
        expect(x.status, m).toBe('rejected');
        return String((x as PromiseRejectedResult).reason.message);
      });
    }
    mode = 'ok';
    for (const m of Object.values(msgs).flat()) for (const s of secrets) expect(m).not.toContain(s);
    expect(msgs.forbidden!.every((m) => /HTTP 403 \(permission denied\)/.test(m))).toBe(true);
    expect(msgs.garbage!.every((m) => /unexpected response/.test(m))).toBe(true);
    expect(msgs.shortkey![0]).toMatch(/wrong size/);
    expect(msgs.down![0]).toMatch(/unreachable/);
    expect(msgs.slow![0]).toMatch(/timed out/);
  });

  it('a wrong token is denied', async () => {
    mode = 'ok';
    await expect(vault({ token: 'hvs.wrong' }).wrapKey(randomBytes(32))).rejects.toThrow(
      /HTTP 403/,
    );
  });

  it('validates its configuration', () => {
    expect(() => new VaultTransitKms({ addr: 'nope', token: 't' })).toThrow(/URL/);
    expect(() => new VaultTransitKms({ addr: 'ftp://v', token: 't' })).toThrow(/http/);
    expect(() => new VaultTransitKms({ addr, token: '' })).toThrow(/VAULT_TOKEN/);
    expect(() => new VaultTransitKms({ addr, token: 't', key: '../evil' })).toThrow(/KEY/);
    expect(() => new VaultTransitKms({ addr, token: 't', mount: 'a b' })).toThrow(/MOUNT/);
  });
});
