# onemcp

**Google dla AI nad narzędziami i danymi.** Jeden endpoint MCP, cztery meta-narzędzia, setki źródeł (serwery MCP, API, strony) i jedno saldo.

```
agent ──search("cena ETH i gas")──▶ onemcp ──▶ karty: coingecko.price.simple, etherscan.gas.oracle
agent ──call(coingecko.price.simple, {ids:"ethereum"})──▶ onemcp ──proxy──▶ CoinGecko Pro
                                                         ◀── {data, meta:{cost, cached}, untrusted}
```

> Status: **F0 — inicjalizacja**. Kod funkcji jeszcze nie istnieje. Zobacz [PLAN.md](PLAN.md) i [TASKS.md](TASKS.md).

## Dokumentacja

| Plik                                                     | Zawartość                                            |
| -------------------------------------------------------- | ---------------------------------------------------- |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)                 | wizja, problem, persony, model biznesowy, zakres MVP |
| [ARCHITECTURE.md](ARCHITECTURE.md)                       | komponenty, przepływy, model danych, SLO, stos       |
| [PLAN.md](PLAN.md)                                       | roadmapa F0–F9, kryteria akceptacji, ryzyka          |
| [TASKS.md](TASKS.md)                                     | zadania `OMCP-###` z Definition of Done              |
| [AGENTS.md](AGENTS.md)                                   | zasady pracy dla agentów AI i ludzi                  |
| [SECURITY.md](SECURITY.md)                               | polityka bezpieczeństwa i kontrole                   |
| [docs/meta-tools.md](docs/meta-tools.md)                 | kontrakt `onemcp_search/describe/call/balance`       |
| [docs/connector-manifest.md](docs/connector-manifest.md) | specyfikacja manifestu konektora                     |
| [docs/billing.md](docs/billing.md)                       | ledger, Stripe, postpaid, BYOK                       |
| [docs/threat-model.md](docs/threat-model.md)             | model zagrożeń (STRIDE)                              |
| [docs/dsh-plugin.md](docs/dsh-plugin.md)                 | czat i plugin do DeepSeek Harness                    |
| [docs/adr/](docs/adr/)                                   | decyzje architektoniczne                             |

## Szybki start (dev)

Wymagania: Node.js 24+, pnpm 10+, Docker.

```bash
cp .env.example .env
pnpm install
pnpm infra:up            # Postgres 17 + pgvector, Redis 7
pnpm dev                 # gateway :4000, api :4100 (od F0/OMCP-004)
```

Reset lokalnych danych: `docker compose down -v`.

## Struktura

```
apps/gateway        data plane — endpoint MCP
apps/api            control plane — konta, katalog, billing
apps/web            dashboard (Nuxt 3)
packages/shared     typy, DTO, Money, błędy
packages/db         Prisma + RLS
packages/connector-sdk  schemat manifestu, importer OpenAPI, adaptery
packages/dsh-plugin plugin do DeepSeek Harness (czat)
packages/cli        most stdio ↔ HTTP
connectors/         manifesty konektorów
infra/              infrastruktura (compose init, później Helm, k6)
```
