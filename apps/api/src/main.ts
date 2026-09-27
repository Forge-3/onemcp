import { createApiApp } from './bootstrap.js';
import { loadConfig } from './config/config.js';

const cfg = loadConfig();
const app = await createApiApp();
await app.listen(cfg.API_PORT, cfg.API_HOST);
console.log(`onemcp api listening on ${cfg.API_PUBLIC_URL}`);
