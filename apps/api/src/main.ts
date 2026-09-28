import { createApiApp } from './bootstrap.js';
import { loadConfig } from './config/config.js';

const cfg = loadConfig();
const app = await createApiApp();
await app.listen(cfg.API_PORT, cfg.API_HOST);
console.log(`onemcp api listening on ${cfg.API_PUBLIC_URL}`);

// docker stop / rolling restart: stop accepting requests, let workers finish their batch
// (onApplicationShutdown hooks), then close Redis and Postgres.
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    void app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
