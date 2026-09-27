# apps/gateway — data plane

Endpoint MCP `POST /mcp` (Streamable HTTP, bezstanowy) z czterema meta-narzędziami ([docs/meta-tools.md](../../docs/meta-tools.md)). Bez endpointów administracyjnych i webhooków (ADR-0002).

| Ścieżka                                     | Opis                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST /mcp`                                 | MCP JSON-RPC (`initialize`, `tools/list`, `tools/call`); `GET`/`DELETE` → 405 |
| `GET /.well-known/oauth-protected-resource` | RFC 9728, wskazuje serwer autoryzacji (api)                                   |
| `GET /healthz`, `GET /readyz`               | liveness / readiness (Postgres, Redis, katalog)                               |
| `GET /metrics`                              | Prometheus (opcjonalnie `METRICS_TOKEN`)                                      |

Moduły: `auth` (klucze API z cache LRU + pub/sub, JWT OAuth przez JWKS), `catalog` (indeks w pamięci, przeładowanie po `catalog:changed`), `execution` (Executor, rate limiter, cache, circuit breaker, shaping, credentiale BYOK/platformowe), `billing` (rezerwacje Lua), `adapters/mcp-upstream` (pinning hashy, health check), `events` (usage/audyt do strumienia).

## Test z MCP Inspector

```bash
pnpm demo:start
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: http://localhost:4000/mcp
# Header: Authorization = Bearer $(cat .data/demo-api-key)   (albo przejdź przez OAuth — Inspector obsługuje DCR)
```

Testy: `pnpm --filter @onemcp/gateway test` (e2e z mock upstreamem przez prawdziwego klienta MCP), benchmark narzutu: `pnpm bench`.
