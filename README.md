# onemcp

**A search engine and a single bill for the tools AI agents use.** One MCP endpoint, four meta-tools, dozens of data sources (APIs, MCP servers, public registries) and one balance.

```
agent ──search("ETH price and latest block")──▶ onemcp ──▶ cards: coingecko.price.simple, ethereum_rpc.block.latest
agent ──call(coingecko.price.simple, {ids:"ethereum"}, fields:["ethereum.usd"])──▶ onemcp ──proxy──▶ CoinGecko
                                                               ◀── {data, meta:{cost:"$0.0001", cached}, untrusted:true}
```

Instead of loading every tool schema of every MCP server into the model's context, the agent gets four small tools. It searches the catalog, describes only the capability it needs, calls it, and receives a trimmed response in an `untrusted` envelope. Paid sources are billed from one prepaid balance or a monthly invoice.

> **Status: MVP.** The gateway, catalog, billing and dashboard work end to end and are covered by tests. Production hardening (HA, external pentest, SSO/SCIM) is still open. See [docs/production-readiness.md](docs/production-readiness.md).

## Features

- **MCP gateway** (`/mcp`, Streamable HTTP): `onemcp_search`, `onemcp_describe`, `onemcp_call`, `onemcp_balance`. Gateway overhead is about 7 ms p95 per paid call and search is about 3 ms p95 (`pnpm bench`).
- **Catalog**: 28 declarative connectors with 82 capabilities: markets and FX (CoinGecko, Binance, Kraken, NBP, ECB), on-chain data (Etherscan, Ethereum and Solana RPC), company registries and KYC (KRS, GLEIF, VIES, the Polish VAT whitelist), vehicle safety (NHTSA), macro data (World Bank, US Treasury) and more; full list in [connectors/README.md](connectors/README.md). Hybrid full-text and vector search in English and Polish, with a recall@5 ≥ 0.9 gate in CI.
- **No-code connectors**: a YAML manifest, plus importers for OpenAPI, HAR recordings and external MCP servers (tool definitions pinned by hash). Connector Studio adds human review and a legal checklist.
- **Security**: SSRF guard with DNS pinning, Postgres row-level security, API keys stored as HMAC with a pepper, BYOK with envelope encryption (local KMS or Vault Transit), allow/deny policies, scopes, rate limiting, a hash-chained audit log, OAuth 2.1 (PKCE, DCR) for MCP clients and TOTP MFA for operators.
- **Billing**: append-only double-entry ledger, Redis reservations (Lua) with an outbox, Stripe Checkout and webhooks (refunds, disputes), postpaid invoices, spend limits and margin reports.
- **Dashboard** (`apps/web`): overview, playground, demo agent, catalog, keys, BYOK, balance, usage, policies, audit, Studio and operator reports.
- **Clients**: Claude Code and Cursor (HTTP), Claude Desktop (`@onemcp/cli`, a stdio bridge) and DeepSeek Harness chat (`@onemcp/dsh-plugin`).

## Quick start

Requirements: Node.js ≥ 22.19 (24 recommended), pnpm 10 and Docker.

```bash
pnpm install
pnpm infra:up          # Postgres 17 + pgvector, Redis 7 (docker compose)
pnpm demo              # build → .env with random secrets → migrations → seed → connectors → start
```

- Dashboard: http://localhost:3000. Log in as `demo@onemcp.dev` / `demo1234`, or as the operator `admin@onemcp.dev` / `demo1234`. These are local demo accounts created by the seed.
- MCP: http://localhost:4000/mcp. The demo key is written to `.data/demo-api-key` (org "Demo Bank S.A.", $25 prepaid).
- API: http://localhost:4100

Later runs: `pnpm demo:start`. Reset all data: `docker compose down -v && pnpm demo:setup`.

**Everything in Docker** (no local Node): `docker compose --profile app up -d --build`. This serves the dashboard on :3000, the gateway on :4000 and the API on :4100, and writes the demo key to `.data/demo-api-key`.

### Connect an agent

```bash
# Claude Code
claude mcp add --transport http onemcp http://localhost:4000/mcp --header "Authorization: Bearer $(cat .data/demo-api-key)"
# Scripted demo agent
ONEMCP_API_KEY=$(cat .data/demo-api-key) pnpm demo:agent
# MCP Inspector
npx @modelcontextprotocol/inspector   # URL http://localhost:4000/mcp, header Authorization: Bearer <key>
```

Ready-made configs for Claude Desktop, Cursor and DeepSeek Harness are in the dashboard under "Connect agent".

### Optional configuration

All variables are documented in [.env.example](.env.example).

| Variable                                      | Effect                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                           | enables the demo agent in the dashboard (model set by `AGENT_MODEL`)         |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`  | real Stripe Checkout top-ups instead of demo mode                            |
| `ETHERSCAN_API_KEY`, `COINGECKO_DEMO_API_KEY` | platform keys for paid sources; customers can also add their own keys (BYOK) |
| `EMBEDDINGS_PROVIDER=onnx`                    | uses the ONNX model `bge-small-en-v1.5` (downloaded once into `./models`)    |

## Development

```bash
pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm test   # unit + e2e against Postgres/Redis
pnpm search:eval                                                         # search recall@1 / recall@5
pnpm connector:validate                                                  # validate all connector manifests
pnpm bench                                                               # gateway overhead (p50/p95/p99)
```

Tests use a separate `onemcp_test` database and Redis DB 1, both created automatically. If Postgres or Redis is not reachable and Docker is available, the global test setup starts temporary containers on free loopback ports and removes them afterwards. Set `ONEMCP_TEST_DOCKER=0` to disable this. Workspace scripts run one package at a time because the tests share a database.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs format, lint, build, typecheck, tests, the search quality gate, manifest validation, a dependency audit and a k6 SLO gate for the gateway.

## Repository layout

```
apps/gateway            data plane: MCP endpoint, search, calls, reservations (NestJS + Fastify)
apps/api                control plane: accounts, keys, BYOK, billing, OAuth, catalog/Studio, workers
apps/web                dashboard (Vue 3 + Vite + Tailwind)
apps/site               landing page and Cloudflare Worker that serves the dashboard under /app
packages/shared         Money, OnemcpError, meta-tool contracts, crypto, Lua scripts
packages/db             Prisma + RLS, ledger, audit, seed
packages/connector-sdk  manifest schema, importers (OpenAPI/HAR/MCP), search, SafeHttpClient, CLI
packages/cli            @onemcp/cli: stdio ↔ HTTP bridge and scripted demo agent
packages/dsh-plugin     DeepSeek Harness plugin (MCP + skill + profile)
connectors/             connector manifests
deploy/                 single-VM production and staging stack (Docker Compose + Caddy)
infra/                  Postgres init, nginx, k6, CI helpers
```

## Documentation

Design documents are written in **Polish**. They are the source of truth for contracts. Code, comments and commit messages are in English.

| Document                                                                                                     | Contents                                           |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)                                                                     | vision, problem, personas, business model          |
| [ARCHITECTURE.md](ARCHITECTURE.md)                                                                           | components, flows, data model, SLOs, stack         |
| [AGENTS.md](AGENTS.md)                                                                                       | engineering rules for contributors and AI agents   |
| [docs/meta-tools.md](docs/meta-tools.md)                                                                     | the `onemcp_search/describe/call/balance` contract |
| [docs/connector-manifest.md](docs/connector-manifest.md)                                                     | connector manifest specification                   |
| [docs/billing.md](docs/billing.md)                                                                           | ledger, reservations, Stripe, postpaid, BYOK       |
| [docs/threat-model.md](docs/threat-model.md), [SECURITY.md](SECURITY.md), [docs/asvs-l2.md](docs/asvs-l2.md) | security                                           |
| [docs/deploy.md](docs/deploy.md), [docs/staging.md](docs/staging.md)                                         | deployment runbooks                                |
| [docs/compliance.md](docs/compliance.md)                                                                     | DORA, NIS2, KNF, GDPR (draft)                      |
| [docs/dsh-plugin.md](docs/dsh-plugin.md)                                                                     | DeepSeek Harness chat integration                  |
| [docs/adr/](docs/adr/)                                                                                       | architecture decision records                      |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: pull requests require agreeing to the contributor license terms described there. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

onemcp is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, modify and share it for any noncommercial purpose: personal projects, research, education, evaluation, and use by charities and public institutions.

**Commercial use requires a separate license.** This includes running onemcp in or for a business and offering it as a hosted service. Contact [contact@forge-3.com](mailto:contact@forge-3.com).

Copyright 2026 Forge3 spółka z ograniczoną odpowiedzialnością.
