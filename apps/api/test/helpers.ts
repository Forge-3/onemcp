import { createServer } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export interface Stack {
  api: NestFastifyApplication;
  gateway: NestFastifyApplication;
  apiUrl: string;
  gatewayUrl: string;
  close(): Promise<void>;
}

/** Start api + gateway in-process on free ports (workers disabled: tests drain the outbox explicitly). */
export async function startStack(env: Record<string, string> = {}): Promise<Stack> {
  const [apiPort, gwPort] = [await freePort(), await freePort()];
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const gatewayUrl = `http://127.0.0.1:${gwPort}`;
  Object.assign(process.env, {
    API_PORT: String(apiPort),
    GATEWAY_PORT: String(gwPort),
    API_PUBLIC_URL: apiUrl,
    API_INTERNAL_URL: apiUrl,
    GATEWAY_PUBLIC_URL: gatewayUrl,
    WEB_PUBLIC_URL: 'http://localhost:3000',
    WORKERS_ENABLED: 'false',
    AUTH_THROTTLE_MAX: '1000',
    EMBEDDINGS_PROVIDER: 'hash',
    GATEWAY_ORG_RPS: '1000',
    GATEWAY_KEY_RPS: '1000',
    ...env,
  });
  const { createApiApp } = await import('../src/bootstrap.js');
  const { createGatewayApp } = await import('../../gateway/src/bootstrap.js');
  const api = await createApiApp();
  await api.listen(apiPort, '127.0.0.1');
  const gateway = await createGatewayApp();
  await gateway.listen(gwPort, '127.0.0.1');
  return {
    api,
    gateway,
    apiUrl,
    gatewayUrl,
    close: async () => {
      await gateway.close();
      await api.close();
    },
  };
}

export async function http(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: AnyJson }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body: parsed };
}

/** Parsed JSON of unknown shape (tests assert on it freely). */
export type AnyJson = ReturnType<typeof JSON.parse>;
