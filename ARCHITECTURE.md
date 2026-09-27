# ARCHITECTURE — onemcp

> Kontekst biznesowy: [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md). Decyzje i ich uzasadnienia: [docs/adr/](docs/adr/).

## 1. Widok ogólny

```
 Agent (dsh czat / Claude / Cursor / dowolny klient MCP)
        │  MCP Streamable HTTP  (Authorization: Bearer <OAuth token | omcp_live_… key>)
        ▼
 ┌──────────── apps/gateway  (DATA PLANE, NestJS + Fastify, bezstanowy) ─────────────┐
 │ MCP server: onemcp_search · onemcp_describe · onemcp_call · onemcp_balance        │
 │                                                                                   │
 │  SearchService ── in-memory index (BM25 + wektory) → filtry polityk → ranking      │
 │  Executor ─ authz → policy → rate limit → budget.reserve → adapter → shaping      │
 │             → budget.capture/release → usage event → audit                        │
 │  Adapters: openapi | http-manifest | mcp-upstream (F6) | browser (F7)             │
 │  Egress: undici pool + SSRF guard + egress allowlist per konektor                 │
 └─────────┬──────────────────────────────────────────────┬──────────────────────────┘
           │ Redis 7: cache, rate limit, locks,           │ Postgres 17 + pgvector
           │ pub/sub „catalog:changed”, BullMQ            │ (RLS per org)
 ┌─────────┴───── apps/api  (CONTROL PLANE, NestJS + Fastify) ─┴──────────────────────┐
 │ identity: users, orgs, API keys, OAuth 2.1 AS │ catalog: providers, connectors,    │
 │ billing: ledger, Stripe Checkout, webhooki,   │   capabilities, embeddings, review │
 │   invoicing, BYOK credentials                 │ studio: AI onboarding (F7)         │
 │ policies: allow/deny, spend limits            │ audit: hash-chained log            │
 └───────────────────────────────────────────────────────────────────────────────────┘
 apps/web (Vue 3 SPA)        — dashboard: saldo, doładowania, klucze, zużycie, katalog, Studio, playground, agent demo
 packages/dsh-plugin         — plugin Cordis do DeepSeek Harness → czat `dsh web --profile onemcp`
 packages/cli                — `npx @onemcp/cli` — most stdio↔HTTP dla klientów bez Streamable HTTP
```

### Dlaczego dwa procesy (gateway i api)

- **Gateway** obsługuje każde wywołanie agenta. Musi być szybki, bezstanowy i skalować się poziomo. Nie ma endpointów administracyjnych ani webhooków.
- **API** obsługuje rzadkie i wrażliwe operacje: płatności, zarządzanie kluczami i katalogiem. Kompromitacja lub przeciążenie jednego procesu nie przenosi się automatycznie na drugi (ADR-0002).
- Oba procesy korzystają ze wspólnych pakietów `packages/db`, `packages/shared` i `packages/connector-sdk`.

## 2. Struktura monorepo

```
apps/
  gateway/          NestJS + Fastify — MCP endpoint /mcp, health, metrics
  api/              NestJS + Fastify — REST /v1/*, OAuth /oauth/*, Stripe /webhooks/stripe
  web/              Vue 3 + Vite SPA — dashboard (F8, ADR-0009)
packages/
  shared/           typy domenowe, zod DTO, błędy (OnemcpError), stałe, money (micro-units)
  db/               Prisma schema + klient + migracje + helpery RLS (withOrg(orgId, tx))
  connector-sdk/    schemat manifestu (zod), walidator, importer OpenAPI, runtime adapterów
  dsh-plugin/       plugin DeepSeek Harness (Cordis)
  cli/              most stdio → Streamable HTTP
connectors/         manifesty konektorów (1 katalog = 1 provider), wersjonowane w git
infra/              postgres init, (F9) Helm chart, k6, terraform
docs/               ADR, specyfikacje
```

### Moduły NestJS

**apps/gateway/src**

- `mcp/`: transport Streamable HTTP (`@modelcontextprotocol/sdk`), rejestracja czterech meta-narzędzi
- `auth/`: walidacja Bearer (klucz API: hash lookup z cache; OAuth: weryfikacja JWT), budowa `RequestContext { orgId, keyId, scopes }`
- `search/`: `CatalogIndex` (w pamięci), `SearchService`, `Embedder` (ONNX)
- `execution/`: `Executor`, `PolicyGuard`, `RateLimiter`, `BudgetClient`, `ResponseShaper`
- `adapters/`: implementacje `ConnectorAdapter` (openapi, http-manifest, później mcp-upstream i browser)
- `egress/`: `SafeHttpClient` (undici + SSRF guard + allowlist + limity rozmiaru i czasu)
- `observability/`: OTel, pino, `/metrics`

**apps/api/src**

- `identity/`: users, orgs, membership, API keys, OAuth 2.1 Authorization Server (PKCE, DCR zgodnie ze specyfikacją autoryzacji MCP)
- `catalog/`: CRUD providerów i konektorów, import OpenAPI, workflow review i publikacji, generowanie embeddingów (BullMQ)
- `billing/`: `LedgerService`, `StripeService`, webhooki, faktury, `CredentialsService` (BYOK)
- `policies/`: allow/deny listy, limity wydatków per org, klucz i dzień
- `audit/`: zapis i weryfikacja łańcucha hashy
- `studio/`: (F7) AI onboarding konektorów

Zasada: **kontrolery są cienkie**. Walidacja przez zod lub pipes, logika w serwisach, dostęp do DB wyłącznie przez `packages/db`.

## 3. Kluczowe przepływy

### 3.1 `onemcp_search`

1. Auth → `RequestContext`.
2. Zapytanie → embedding (lokalny ONNX, cache LRU po treści zapytania).
3. `CatalogIndex.query()`: BM25 po nazwie, opisie i tagach, podobieństwo kosinusowe po wektorach, fuzja wyników (RRF).
4. Filtr polityk org (allow/deny, dostępność kredytu lub BYOK, status `published`).
5. Top-k (domyślnie 5, maks. 20) zwrócone jako **karty**, czyli ~40–80 tokenów na kartę.

Indeks jest trzymany w pamięci procesu gateway. Przy starcie ładuje go z Postgresa, a po `catalog:changed` (Redis pub/sub) przeładowuje przyrostowo. Przy dużym katalogu (>100k capabilities) przechodzimy na zapytania pgvector z HNSW, bez zmiany interfejsu.

### 3.2 `onemcp_call` (tryb proxy)

```
authz(scope) → PolicyGuard(org allow/deny) → validate(args, JSON Schema, ajv skompilowany i zcache’owany)
 → RateLimiter(org, key, capability; Redis token bucket)
 → cache lookup (jeśli capability.cacheTtl > 0; klucz = hash(capability, args, credentialMode))
 → BudgetClient.reserve(estimatedCost, idempotencyKey)   // dla płatnych; pomijane dla BYOK/free
 → Adapter.execute(capability, args, credential)          // SafeHttpClient, timeout, circuit breaker
 → ResponseShaper(projection `fields`, pagination, max_tokens, untrusted-wrapper)
 → BudgetClient.capture(actualCost) | release()           // przy błędzie upstream → release
 → UsageEvent + Audit (Redis Streams → worker api, at-least-once, ADR-0007)
```

- **Idempotencja**: `call` przyjmuje opcjonalny `idempotency_key`. Rezerwacje i capture są idempotentne po `(orgId, idempotencyKey)`.
- **Circuit breaker** działa per konektor. Po N błędach z rzędu capability jest oznaczana jako `degraded` i spada w rankingu `search`.
- **Odpowiedź** zawsze trafia do koperty `{ data, meta: { cost, cached, source, truncated }, untrusted: true }`. Plugin i skill uczą agenta, że `data` to niezaufana treść.

### 3.3 Tryb handoff (F6)

Dotyczy tylko capabilities z `execution.handoff: allowed` (darmowe lub BYOK). `onemcp_call` z `mode: "handoff"` zwraca URL upstream MCP i krótkotrwały token o ograniczonym scope. onemcp nie widzi wtedy danych ani ich nie rozlicza. Przydaje się przy strumieniowaniu i dużych payloadach.

### 3.4 Doładowanie (prepaid)

`POST /v1/billing/topups` → Stripe Checkout Session → webhook `checkout.session.completed` (weryfikacja podpisu, idempotencja po `event.id`) → `LedgerService.post([debit stripe_clearing, credit org_wallet])`.

### 3.5 Postpaid (faktura miesięczna)

Organizacja ma `billingMode = postpaid` i `creditLimit`. Wywołania księgowane są na `org_receivable`. Cron z początkiem miesiąca agreguje UsageEvents, tworzy Stripe Invoice i uzgadnia ją w ledgerze.

### 3.6 BYOK

`POST /v1/credentials` → sekret szyfrowany envelope encryption (DEK per credential, DEK szyfrowany KEK z KMS) → w gateway odszyfrowany tylko w pamięci na czas wywołania, bez logowania. Capability wywołana z BYOK nie nalicza kosztu upstream.

## 4. Model danych (Prisma, zarys)

| Encja                            | Najważniejsze pola                                                                                                             | Uwagi                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `Org`                            | id, name, billingMode (prepaid/postpaid), creditLimit, region                                                                  | tenant, RLS po `orgId`              |
| `User`, `Membership`             | role: owner/admin/member/billing                                                                                               |                                     |
| `ApiKey`                         | prefix, hash (argon2id/HMAC+pepper), scopes[], orgId, lastUsedAt, expiresAt                                                    | pełny klucz pokazywany raz          |
| `Provider`                       | slug, name, homepage, trustTier                                                                                                |                                     |
| `Connector` / `ConnectorVersion` | manifest (JSONB), manifestHash, status (draft/review/published/deprecated), reviewedBy                                         | wersje są niemutowalne              |
| `Capability`                     | id (`provider.group.action`), title, summary, inputSchema, outputHint, pricing, cacheTtl, embedding `vector(384)`, tsv, status |                                     |
| `Credential`                     | orgId?, providerId, mode (platform/byok), ciphertext, dekWrapped, kmsKeyId                                                     | orgId=null dla kluczy platformowych |
| `LedgerAccount`                  | orgId?, type (wallet/receivable/revenue/upstream_cost/stripe_clearing/reserve)                                                 |                                     |
| `LedgerEntry`                    | txId, accountId, amount (BigInt, micro-units, ±), idempotencyKey, createdAt                                                    | append-only, suma per tx = 0        |
| `Reservation`                    | orgId, amount, status (held/captured/released/expired), expiresAt                                                              | TTL, sweep job                      |
| `UsageEvent`                     | orgId, keyId, capabilityId, latencyMs, costMicros, status, cached                                                              | partycjonowane po miesiącu          |
| `Policy`                         | orgId, allow[], deny[], spendLimits                                                                                            |                                     |
| `AuditEvent`                     | seq, orgId, actor, action, payloadHash, prevHash, hash                                                                         | łańcuch hashy                       |

Pieniądze są zawsze typu `BigInt` w **micro-units** (1 USD = 1 000 000). Nigdy nie używamy `float`.

## 5. Wydajność: cele i środki

| Metryka                                       | Cel (p95)      |
| --------------------------------------------- | -------------- |
| Narzut gateway na `call` (bez czasu upstream) | < 15 ms        |
| `onemcp_search`                               | < 50 ms        |
| `call` z trafieniem w cache                   | < 5 ms narzutu |
| Autoryzacja klucza (z cache)                  | < 1 ms         |

Środki:

- Fastify zamiast Express,
- pule keep-alive w undici per host upstream,
- indeks katalogu w pamięci,
- ajv prekompilowany per capability,
- cache kluczy API w pamięci (LRU, TTL 60 s, unieważniany pub/sub),
- rezerwacje budżetu przez skrypt Lua w Redis z asynchronicznym zapisem do ledgera w Postgresie przez outbox,
- zapisy usage i audytu poza ścieżką krytyczną (BullMQ z gwarancją dostarczenia),
- OTel spany na każdym etapie.

Testy obciążeniowe (k6) wchodzą do CI w F9.

> Uwaga do rezerwacji w Redis: Redis jest tu _szybką blokadą_, a źródłem prawdy pozostaje ledger w Postgresie. Job rekoncyliacji porównuje oba magazyny co minutę i alarmuje przy rozbieżności. Szczegóły w [docs/billing.md](docs/billing.md).

## 6. Bezpieczeństwo (skrót)

Pełny opis: [SECURITY.md](SECURITY.md) i [docs/threat-model.md](docs/threat-model.md).

- Izolacja tenantów: Postgres RLS (`SET LOCAL app.org_id`) oraz filtry w serwisach (obrona w głąb).
- Egress: SSRF guard (blokada RFC1918, link-local, metadata), allowlista hostów per manifest, DNS pinning.
- Prompt injection: odpowiedzi upstream opakowane jako `untrusted`, bez wykonywania instrukcji w gateway. Opisy capabilities przechodzą review przed publikacją.
- Rug-pull upstream MCP: `manifestHash` i hash definicji narzędzi. Zmiana definicji wyłącza capability do czasu ponownego review.
- Sekrety: KMS/Vault, envelope encryption, brak sekretów w logach (pino redact).
- Audit log: append-only z łańcuchem hashy i weryfikacją okresową.

## 7. Stos technologiczny

| Obszar          | Wybór                                                                              |
| --------------- | ---------------------------------------------------------------------------------- |
| Runtime         | Node.js 24 LTS, TypeScript 5.9 (strict)                                            |
| Framework       | NestJS 11 + `@nestjs/platform-fastify`                                             |
| MCP             | `@modelcontextprotocol/sdk` (Streamable HTTP)                                      |
| DB              | PostgreSQL 17 + pgvector + pg_trgm, Prisma                                         |
| Cache / kolejki | Redis 7 (Lua, pub/sub, Streams — ADR-0007)                                         |
| Walidacja       | zod (DTO, manifesty), ajv (JSON Schema argumentów)                                 |
| HTTP egress     | undici                                                                             |
| Embeddingi      | `@huggingface/transformers` (ONNX), `bge-small-en-v1.5` (384 wymiary)              |
| Płatności       | Stripe (Checkout, Invoicing, webhooks)                                             |
| Frontend        | Vue 3 + Vite + Tailwind 4 (ADR-0009)                                               |
| Czat            | DeepSeek Harness (`@deepseek-ai/dsh`) + `@onemcp/dsh-plugin`                       |
| Testy           | Vitest (unit), Supertest/undici (e2e), Testcontainers (Postgres, Redis), k6 (load) |
| Observability   | OpenTelemetry, pino, Prometheus `/metrics`                                         |
