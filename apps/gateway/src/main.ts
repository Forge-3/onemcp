import { createGatewayApp } from './bootstrap.js';
import { loadConfig } from './config/config.js';
import { startTracing } from './observability/tracing.js';

const cfg = loadConfig();
const stopTracing = await startTracing(cfg.OTEL_EXPORTER_OTLP_ENDPOINT, 'onemcp-gateway');
const app = await createGatewayApp();
await app.listen(cfg.GATEWAY_PORT, cfg.GATEWAY_HOST);
console.log(
  `onemcp gateway listening on ${cfg.GATEWAY_PUBLIC_URL} (MCP: ${cfg.GATEWAY_PUBLIC_URL}/mcp)`,
);
process.on('SIGTERM', () => void app.close().then(stopTracing));
