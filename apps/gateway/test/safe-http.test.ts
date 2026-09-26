import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isBlockedAddress } from '../src/egress/ip.js';
import { EgressError, SafeHttpClient } from '../src/egress/safe-http.js';

let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/big')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ x: 'y'.repeat(50_000) }));
    } else if (req.url?.startsWith('/slow')) {
      setTimeout(() => res.end('{}'), 1500);
    } else if (req.url?.startsWith('/redirect-meta')) {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    } else if (req.url?.startsWith('/redirect-evil')) {
      res.writeHead(302, { location: 'https://evil.example/' });
      res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ua: req.headers['user-agent'] }));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const req = (
  url: string,
  allowHosts: string[],
  extra: Partial<Parameters<SafeHttpClient['request']>[0]> = {},
) => ({
  method: 'GET',
  url: new URL(url),
  headers: {},
  allowHosts,
  timeoutMs: 1000,
  maxBytes: 10_000,
  ...extra,
});

async function expectEgress(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(EgressError);
  expect((e as EgressError).code).toBe(code);
}

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fe80::1',
    'fd00:ec2::254',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '[::1]',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '104.16.0.1'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe('SafeHttpClient SSRF guard (OMCP-203)', () => {
  const client = new SafeHttpClient({ allowHttp: true });

  it('blocks cloud metadata IP even when allowlisted', async () => {
    await expectEgress(
      client.request(req('http://169.254.169.254/latest/meta-data/', ['169.254.169.254'])),
      'SSRF_BLOCKED',
    );
  });

  it('blocks IPv6 loopback literal', async () => {
    await expectEgress(
      client.request(req(`http://[::1]:${port}/`, ['[::1]', '::1'])),
      'SSRF_BLOCKED',
    );
  });

  it('blocks hostnames resolving to loopback (localhost)', async () => {
    await expectEgress(
      client.request(req(`http://localhost:${port}/`, ['localhost'])),
      'SSRF_BLOCKED',
    );
  });

  it('blocks hosts that are not allowlisted', async () => {
    await expectEgress(
      client.request(req('https://example.com/', ['api.example.com'])),
      'HOST_NOT_ALLOWED',
    );
  });

  it('blocks http when not allowed, and userinfo tricks', async () => {
    const strict = new SafeHttpClient();
    await expectEgress(
      strict.request(req('http://api.example.com/', ['api.example.com'])),
      'SCHEME_NOT_ALLOWED',
    );
    await expectEgress(
      client.request(req('https://user:pw@api.example.com/', ['api.example.com'])),
      'HOST_NOT_ALLOWED',
    );
    await expectEgress(
      client.request(req('file:///etc/passwd', ['api.example.com'])),
      'SCHEME_NOT_ALLOWED',
    );
  });

  it('DNS rebinding: any private answer blocks the host', async () => {
    const rebinding = new SafeHttpClient({
      allowHttp: true,
      resolver: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    });
    await expectEgress(
      rebinding.request(req('http://rebind.test/', ['rebind.test'])),
      'SSRF_BLOCKED',
    );
  });

  it('DNS rebinding: second resolution returning private is caught at connect time', async () => {
    let n = 0;
    const flip = new SafeHttpClient({
      allowHttp: true,
      resolver: async () =>
        n++ === 0
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '127.0.0.1', family: 4 }],
    });
    await flip.resolveChecked('flip.test'); // first check passes
    await expectEgress(
      flip.request(req(`http://flip.test:${port}/`, ['flip.test'])),
      'SSRF_BLOCKED',
    );
  });

  describe('with an explicitly allowed local mock', () => {
    const local = new SafeHttpClient({ allowHttp: true, allowPrivate: [] });
    let mock: SafeHttpClient;
    beforeAll(() => {
      mock = new SafeHttpClient({ allowHttp: true, allowPrivate: [`localhost:${port}`] });
    });

    it('fetches and sets a user agent', async () => {
      const r = await mock.request(req(`http://localhost:${port}/`, ['localhost']));
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body.toString()).ua).toMatch(/onemcp/);
    });

    it('enforces the response size cap', async () => {
      await expectEgress(
        mock.request(req(`http://localhost:${port}/big`, ['localhost'])),
        'TOO_LARGE',
      );
    });

    it('enforces timeouts', async () => {
      await expectEgress(
        mock.request(req(`http://localhost:${port}/slow`, ['localhost'], { timeoutMs: 200 })),
        'TIMEOUT',
      );
    });

    it('re-checks redirects: to metadata IP', async () => {
      await expectEgress(
        mock.request(
          req(`http://localhost:${port}/redirect-meta`, ['localhost', '169.254.169.254']),
        ),
        'SSRF_BLOCKED',
      );
    });

    it('re-checks redirects: to a non-allowlisted host', async () => {
      await expectEgress(
        mock.request(req(`http://localhost:${port}/redirect-evil`, ['localhost'])),
        'HOST_NOT_ALLOWED',
      );
    });

    it('allow-private is exact host:port', async () => {
      await expectEgress(
        local.request(req(`http://localhost:${port}/`, ['localhost'])),
        'SSRF_BLOCKED',
      );
    });
  });
});
