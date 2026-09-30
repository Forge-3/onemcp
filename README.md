# onemcp

**Google dla AI nad narzędziami i danymi.** Jeden endpoint MCP, cztery meta-narzędzia, dziesiątki źródeł (API, serwery MCP, rejestry) i jedno saldo.

```
agent ──search("cena ETH i ostatni blok")──▶ onemcp ──▶ karty: coingecko.price.simple, ethereum_rpc.block.latest
agent ──call(coingecko.price.simple, {ids:"ethereum"}, fields:["ethereum.usd"])──▶ onemcp ──proxy──▶ CoinGecko
                                                               ◀── {data, meta:{cost:"$0.0001", cached}, untrusted:true}
```

> Status: **MVP / demo** (F0–F6 zrealizowane w zakresie opisanym w [TASKS.md](TASKS.md); F7–F9 częściowo). Scenariusz prezentacji: [docs/DEMO.md](docs/DEMO.md).

## Co działa

- **Gateway MCP** (`/mcp`, Streamable HTTP): `onemcp_search`, `onemcp_describe`, `onemcp_call`, `onemcp_balance`; narzut p95 ≈ 7 ms na płatne wywołanie, wyszukiwanie p95 ≈ 3 ms.
- **Katalog**: 11 konektorów / 43 capabilities (CoinGecko, Etherscan, Ethereum RPC, NBP, EBC/Frankfurter, Open-Meteo, GLEIF, KRS, Wikipedia, DefiLlama, CoinGecko Pro), hybrydowe wyszukiwanie PL/EN (recall@5 = 1,0 na 65 zapytaniach).
- **Konektory bez kodu**: manifest YAML, import z OpenAPI, nagrania HAR i zewnętrznych serwerów MCP (z pinningiem definicji narzędzi), Connector Studio z review i checklistą prawną.
- **Bezpieczeństwo**: SSRF guard z pinningiem DNS, Postgres RLS, klucze API (HMAC+pepper), BYOK z envelope encryption, polityki allow/deny, scopes, rate limiting, audit log z łańcuchem hashy, OAuth 2.1 (PKCE, DCR) dla klientów MCP.
- **Rozliczenia**: ledger podwójnego zapisu (append-only), rezerwacje w Redis (Lua) + outbox, Stripe Checkout i webhooki (zwroty, spory), postpaid z fakturami, limity wydatków, raport marży.
- **Dashboard** (`apps/web`): przegląd, playground, agent demo (Claude), katalog, klucze, BYOK, saldo, zużycie, polityki, audyt, Studio i raporty operatora.
- **Klienci**: Claude Code / Cursor (HTTP), Claude Desktop (`@onemcp/cli`, most stdio), czat DeepSeek Harness (`@onemcp/dsh-plugin`).

## Szybki start

Wymagania: Node.js ≥ 22.19 (zalecany 24), pnpm 10, Docker.

```bash
pnpm install
pnpm infra:up          # Postgres 17 + pgvector, Redis 7 (docker compose)
pnpm demo              # build → .env z losowymi sekretami → migracje → seed → konektory → start
```

- Dashboard: http://localhost:3000, `demo@onemcp.dev` / `demo1234` (operator: `admin@onemcp.dev` / `demo1234`)
- MCP: http://localhost:4000/mcp, klucz demo w `.data/demo-api-key` (org „Demo Bank S.A.”, $25 prepaid)
- API: http://localhost:4100

Kolejne uruchomienia: `pnpm demo:start`. Reset danych: `docker compose down -v && pnpm demo:setup`.

**Wszystko w Dockerze** (bez lokalnego Node): `docker compose --profile app up -d --build` (dashboard :3000, gateway :4000, api :4100; klucz demo pojawi się w `.data/demo-api-key`).

### Podłącz agenta

```bash
# Claude Code
claude mcp add --transport http onemcp http://localhost:4000/mcp --header "Authorization: Bearer $(cat .data/demo-api-key)"
# skryptowany agent (test akceptacyjny F2)
ONEMCP_API_KEY=$(cat .data/demo-api-key) pnpm demo:agent
# MCP Inspector
npx @modelcontextprotocol/inspector   # URL http://localhost:4000/mcp, nagłówek Authorization: Bearer <klucz>
```

Claude Desktop, Cursor i DeepSeek Harness: gotowe konfiguracje w dashboardzie → „Podłącz agenta”.

### Opcjonalnie

| Zmienna                                       | Efekt                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                           | włącza „Agent (demo)” w dashboardzie (model `AGENT_MODEL`, domyślnie `claude-opus-5`) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`  | doładowania przez Stripe Checkout zamiast trybu demo                                  |
| `ETHERSCAN_API_KEY`, `COINGECKO_DEMO_API_KEY` | klucze platformowe; klient może też dodać własne w „Własne klucze (BYOK)”             |
| `EMBEDDINGS_PROVIDER=onnx`                    | wymusza model ONNX `bge-small-en-v1.5` (pobierany raz do `./models`)                  |

## Jakość

```bash
pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm test   # ~170 testów (unit + e2e z Postgres/Redis)
pnpm search:eval                                                         # recall@1 / recall@5 wyszukiwania
pnpm bench                                                               # narzut gatewaya (p50/p95/p99)
```

Testy używają osobnej bazy `onemcp_test` i Redis DB 1 (tworzone automatycznie). Jeśli Postgres albo Redis nie odpowiada, a Docker jest dostępny, globalny setup testów sam uruchamia tymczasowe kontenery (`pgvector/pgvector:pg17`, `redis:7-alpine`) na wolnych portach loopback i usuwa je po testach (także po nieudanym starcie; kontenery osierocone przez przerwane runy są sprzątane przy kolejnym). Wyłączenie: `ONEMCP_TEST_DOCKER=0`. Skrypty `pnpm -r` działają po jednym pakiecie (`workspaceConcurrency: 1`), bo testy dzielą bazę.

CI: [.github/workflows/ci.yml](.github/workflows/ci.yml) na organizacyjnym runnerze self-hosted `[self-hosted, Linux, X64]` (wymaga Dockera). Workflow ma kontenery serwisowe, build, bramkę jakości wyszukiwania, walidację manifestów, audyt zależności (`pnpm audit --prod`, blokuje przy wysokich) i bramkę SLO gateway (k6, `infra/k6/run-slo.sh`). Aktualizacje zależności: Dependabot.

## Dokumentacja

| Plik                                                                                                         | Zawartość                                            |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)                                                                     | wizja, problem, persony, model biznesowy, zakres MVP |
| [ARCHITECTURE.md](ARCHITECTURE.md)                                                                           | komponenty, przepływy, model danych, SLO, stos       |
| [PLAN.md](PLAN.md) / [TASKS.md](TASKS.md)                                                                    | roadmapa F0–F9 i zadania z DoD (stan realizacji)     |
| [AGENTS.md](AGENTS.md)                                                                                       | zasady pracy dla agentów AI i ludzi                  |
| [docs/DEMO.md](docs/DEMO.md)                                                                                 | scenariusz demo dla klienta (20 min)                 |
| [docs/meta-tools.md](docs/meta-tools.md)                                                                     | kontrakt `onemcp_search/describe/call/balance`       |
| [docs/connector-manifest.md](docs/connector-manifest.md)                                                     | specyfikacja manifestu konektora                     |
| [docs/billing.md](docs/billing.md)                                                                           | ledger, rezerwacje, Stripe, postpaid, BYOK           |
| [docs/threat-model.md](docs/threat-model.md), [SECURITY.md](SECURITY.md), [docs/asvs-l2.md](docs/asvs-l2.md) | bezpieczeństwo                                       |
| [docs/compliance.md](docs/compliance.md)                                                                     | DORA, NIS2, KNF, RODO (szkic)                        |
| [docs/dsh-plugin.md](docs/dsh-plugin.md)                                                                     | czat na DeepSeek Harness (wyniki spike’u)            |
| [docs/adr/](docs/adr/)                                                                                       | decyzje architektoniczne (0001–0010)                 |

## Struktura

```
apps/gateway            data plane, endpoint MCP, wyszukiwanie, wywołania, rezerwacje (NestJS + Fastify)
apps/api                control plane, konta, klucze, BYOK, billing, OAuth, katalog/Studio, workery
apps/web                dashboard (Vue 3 + Vite + Tailwind)
packages/shared         Money, OnemcpError, kontrakty meta-narzędzi, krypto, skrypty Lua
packages/db             Prisma + RLS, ledger, audyt, seed
packages/connector-sdk  schemat manifestu, importery (OpenAPI/HAR/MCP), wyszukiwarka, SafeHttpClient, CLI
packages/cli            @onemcp/cli, most stdio ↔ HTTP, skryptowany agent demo
packages/dsh-plugin     plugin DeepSeek Harness (MCP + skill + profil)
connectors/             manifesty konektorów
infra/                  postgres init, nginx, k6, CI
```
