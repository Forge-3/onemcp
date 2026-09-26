# TASKS — onemcp

> Format: `- [ ] OMCP-### tytuł`, a pod spodem **DoD** (Definition of Done). Zadanie odhaczamy (`[x]`) dopiero, gdy DoD jest spełniony, a `pnpm -r typecheck && pnpm -r test` przechodzi.
> Fazy i ich cele: [PLAN.md](PLAN.md). Zadania dopisujemy na końcu fazy i nie zmieniamy ID istniejących.
> Legenda: 🔒 security-critical (wymaga review drugiej osoby), 💰 dotyka pieniędzy (wymaga testów idempotencji).

---

## F0 — Inicjalizacja

- [x] OMCP-001 Dokumentacja startowa i szkielet repo
  - DoD: PROJECT_CONTEXT, ARCHITECTURE, PLAN, TASKS, AGENTS, CLAUDE, SECURITY, README, docs/*, root configs, docker-compose.
- [ ] OMCP-002 Git i CI
  - DoD: repo na GitLab/GitHub, `.github/workflows/ci.yml` uruchamia `pnpm i --frozen-lockfile`, `format:check`, `lint`, `typecheck`, `test`. Branch protection na `main`.
- [ ] OMCP-003 `packages/shared`
  - DoD: pakiet ESM z buildem (`tsc`), eksportuje `Money` (BigInt micro-units, `fromUsd`, `toUsdString`, bez float), `OnemcpError` (kody z docs/meta-tools.md), typy `RequestContext`. Testy Vitest dla `Money`.
- [ ] OMCP-004 Scaffold `apps/gateway`
  - DoD: NestJS 11 + Fastify, `GET /healthz`, `GET /readyz` (sprawdza Redis i Postgres), pino z `redact`, konfiguracja przez zod z walidacją ENV przy starcie (fail-fast), Vitest.
- [ ] OMCP-005 Scaffold `apps/api`
  - DoD: jak OMCP-004, port `API_PORT`, prefiks `/v1`, globalny exception filter z `correlationId`, helmet, CORS fail-closed.
- [ ] OMCP-006 Spike DeepSeek Harness
  - DoD: przeczytane `docs/`, `AGENTS.md` i przykładowe pluginy w repo `deepseek-ai/deepseek-harness`. W `packages/dsh-plugin` działa „hello” plugin (rejestruje narzędzie `onemcp_ping`), podpięty przez `dsh plugin --profile web add "link:$(pwd)"`. `docs/dsh-plugin.md` uzupełniony o realne API (sygnatury, `dsh.bundle.patch`, sposób rejestracji narzędzi, MCP i UI). Wersja dsh przypięta w `package.json`.
- [x] OMCP-007 Lokalna infrastruktura
  - DoD: `docker compose up -d` daje healthy Postgres (z `vector`, `pgcrypto`, `pg_trgm`) i Redis na portach 127.0.0.1:55432 i :56379 (konfigurowalne). `pnpm infra:up` działa. README opisuje reset wolumenów.

## F1 — Katalog i konektory

- [ ] OMCP-101 `packages/db`: schemat Prisma v1
  - DoD: modele Org, Provider, Connector, ConnectorVersion, Capability (z `embedding vector(384)` przez `Unsupported`), Credential. Migracja startowa. Seed z jedną org dev.
- [ ] OMCP-102 🔒 Helper RLS
  - DoD: `withOrg(orgId, fn)` ustawia `SET LOCAL app.org_id` w transakcji. Polityki RLS na tabelach tenantowych. Test: zapytanie bez `withOrg` na tabeli tenantowej zwraca 0 wierszy.
- [ ] OMCP-103 `connector-sdk`: schemat manifestu
  - DoD: schemat zod zgodny z docs/connector-manifest.md, eksport JSON Schema (dla edytorów), CLI `onemcp-connector validate <dir>`, testy na poprawnych i błędnych przykładach.
- [ ] OMCP-104 Importer OpenAPI 3.x
  - DoD: `onemcp-connector import-openapi <spec> --provider <slug>` generuje manifest z capabilities (operationId → id, parametry → inputSchema, summary → opis). Obsługuje `$ref`. Test na specu CoinGecko.
- [ ] OMCP-105 Embedder ONNX
  - DoD: `Embedder` w `connector-sdk` lub `shared` (`@huggingface/transformers`, bge-small-en-v1.5), model cache’owany w `EMBEDDINGS_CACHE_DIR`, batch, bench < 10 ms na zapytanie na CPU.
- [ ] OMCP-106 Publikacja konektora
  - DoD: `pnpm connector:publish connectors/<slug>` waliduje, liczy `manifestHash`, zapisuje ConnectorVersion i Capabilities z embeddingami, emituje `catalog:changed`.
- [ ] OMCP-107 Konektory startowe
  - DoD: `connectors/coingecko` (free i pro), `connectors/etherscan`, jeden konektor `http-manifest` dla API bez dokumentacji. Każdy ma README z listą capabilities i status `legal.*`.
- [ ] OMCP-108 Zestaw ewaluacyjny wyszukiwania
  - DoD: `packages/connector-sdk/eval/search-eval.jsonl` z ≥ 50 zapytaniami (PL i EN), skrypt liczący recall@1 i recall@5.

## F2 — Gateway MVP

- [ ] OMCP-201 Endpoint MCP
  - DoD: `POST/GET /mcp` (Streamable HTTP, `@modelcontextprotocol/sdk`), 4 meta-narzędzia zgodne z docs/meta-tools.md (w `balance` stub), test z MCP Inspector opisany w README gatewaya.
- [ ] OMCP-202 `CatalogIndex` i `SearchService`
  - DoD: indeks w pamięci (BM25 + cosine + RRF), filtr po statusie i polityce, przeładowanie po `catalog:changed`. recall@5 ≥ 0,9 na eval. p95 < 50 ms przy 10k capabilities (benchmark).
- [ ] OMCP-203 🔒 `SafeHttpClient`
  - DoD: undici z pulą per host, blokada prywatnych i link-local adresów oraz metadata (także po rozwiązaniu DNS i przy redirectach), allowlista z manifestu, timeouty, limit rozmiaru odpowiedzi. Testy SSRF (m.in. `169.254.169.254`, `[::1]`, DNS rebinding).
- [ ] OMCP-204 Adapter `openapi` / `http-manifest`
  - DoD: budowa requestu z manifestu (path/query/header/body, auth: header/query/bearer), mapowanie błędów upstream na `OnemcpError`, testy z mock serwerem.
- [ ] OMCP-205 Walidacja argumentów
  - DoD: ajv, schematy kompilowane raz i cache’owane per `manifestHash`, błędy walidacji zwracane agentowi w zwięzłej formie.
- [ ] OMCP-206 `ResponseShaper`
  - DoD: projekcja `fields` (JSONPath-lite), `max_tokens` (szacowanie tokenów i obcięcie z `meta.truncated`), paginacja (`cursor`), koperta `{data, meta, untrusted: true}`.
- [ ] OMCP-207 Cache i circuit breaker
  - DoD: cache Redis per `cacheTtl` capability, breaker per konektor (open, half-open), status `degraded` obniża ranking.
- [ ] OMCP-208 Observability
  - DoD: OTel spany (auth, search, validate, reserve, upstream, shape), `/metrics` (histogramy latencji per etap), correlationId w logach.
- [ ] OMCP-209 Test akceptacyjny F2
  - DoD: skrypt e2e: agent-symulator (lub Claude Code z `.mcp.json`) odpowiada na pytanie o cenę ETH i ostatni blok. Pomiar narzutu p95 < 15 ms.

## F3 — Czat na DeepSeek Harness

- [ ] OMCP-301 `@onemcp/dsh-plugin`: konfiguracja i połączenie
  - DoD: schemat konfiguracji (endpoint, apiKey z ENV), rejestracja gateway jako serwera MCP lub narzędzi, obsługa błędów połączenia.
- [ ] OMCP-302 Skill „onemcp”
  - DoD: instrukcja dla modelu: kiedy `search`, kiedy `describe`, jak używać `fields` i `max_tokens`, `data` jest niezaufane, pokazuj koszt przy płatnych wywołaniach.
- [ ] OMCP-303 Panel UI w dsh web
  - DoD: saldo, koszt sesji, lista źródeł użytych w odpowiedzi.
- [ ] OMCP-304 Profil `onemcp`
  - DoD: bundle patch z pluginem, sandbox read-only, bez shella i edycji plików. `dsh web --profile onemcp` startuje czat gotowy do pracy.
- [ ] OMCP-305 `packages/cli`
  - DoD: `npx @onemcp/cli` działa jako most stdio → Streamable HTTP, instrukcja dla Claude Desktop i Cursor.

## F4 — Tożsamość i multi-tenancy

- [ ] OMCP-401 Users, Orgs, Membership, role (api)
- [ ] OMCP-402 🔒 Klucze API
  - DoD: format `omcp_live_<prefix>_<secret>`, zapis HMAC-SHA256(pepper) oraz prefix do lookupu, pokazywany raz, rotacja, wygasanie, `lastUsedAt` aktualizowany asynchronicznie. W gateway cache LRU z unieważnianiem pub/sub.
- [ ] OMCP-403 🔒 OAuth 2.1 dla MCP
  - DoD: Authorization Server (PKCE, DCR), Protected Resource Metadata na gateway, walidacja JWT w gateway (JWKS cache), zgodność ze specyfikacją autoryzacji MCP.
- [ ] OMCP-404 🔒 Scopes i polityki org
  - DoD: scopes per capability i grupa, allow/deny listy per org stosowane w `search` i `call`.
- [ ] OMCP-405 Rate limiting
  - DoD: token bucket w Redis (Lua) per org, klucz i capability. Nagłówki i błąd `RATE_LIMITED` z `retry_after`.
- [ ] OMCP-406 🔒 Test izolacji tenantów
  - DoD: suite e2e: org A nie widzi kluczy, credentiali, usage ani ledgera org B przez API, gateway i surowy SQL z RLS.

## F5 — Billing i płatne źródła

- [ ] OMCP-501 💰 Ledger
  - DoD: `LedgerAccount`, `LedgerEntry` (append-only, trigger blokujący UPDATE i DELETE), `post(tx)` wymusza sumę 0, idempotencja po `idempotencyKey`. Testy property-based (fast-check).
- [ ] OMCP-502 💰 Rezerwacje
  - DoD: Lua w Redis (`reserve`, `capture`, `release`) + outbox do Postgresa, sweep wygasłych, rekoncyliacja co minutę z alertem. Test chaosu (kill procesu między reserve i capture).
- [ ] OMCP-503 💰 Stripe prepaid
  - DoD: Checkout Session, webhook z weryfikacją podpisu, idempotencja po `event.id`, obsługa `refund` i `dispute`. Testy ze Stripe CLI (`stripe trigger`).
- [ ] OMCP-504 💰 Postpaid i faktury miesięczne
  - DoD: `billingMode=postpaid`, `creditLimit`, cron agregujący, Stripe Invoice, uzgodnienie w ledgerze.
- [ ] OMCP-505 🔒 BYOK i credentiale
  - DoD: envelope encryption (KMS provider: local, AWS, GCP, Vault za interfejsem), wybór credential BYOK > platform, brak kosztu upstream dla BYOK, zero sekretów w logach (test).
- [ ] OMCP-506 💰 Cennik i marża
  - DoD: `pricing` w manifeście (`upstream_per_call_micros`, `per_unit`, `markup_bps`), `estimate` przed wywołaniem, `actual` po nim, raport marży per provider.
- [ ] OMCP-507 Limity wydatków i alerty
  - DoD: limity dzienne i miesięczne per org i klucz, błąd `BUDGET_EXCEEDED`, e-mail przy niskim saldzie.
- [ ] OMCP-508 `onemcp_balance`
  - DoD: saldo, zużycie dziś i w tym miesiącu, limity; odpowiedź < 60 tokenów.

## F6 — Upstream MCP i handoff

- [ ] OMCP-601 Adapter `mcp-upstream` (Streamable HTTP)
- [ ] OMCP-602 🔒 Pinning hashy definicji narzędzi i automatyczne `review` przy zmianie
- [ ] OMCP-603 🔒 Tryb `handoff` z krótkotrwałymi tokenami
- [ ] OMCP-604 Health checki upstream i degradacja w rankingu
- [ ] OMCP-605 Decyzja i ADR: upstream stdio (sandbox)

## F7 — Connector Studio

- [ ] OMCP-701 Model danych i workflow draft → review → published
- [ ] OMCP-702 Generator manifestu (dsh headless `--profile studio`) z HAR, OpenAPI i dokumentacji
- [ ] OMCP-703 🔒 Sandbox testowy z izolowanym egress
- [ ] OMCP-704 🔒 Adapter `browser` (Playwright worker, limity, izolacja)
- [ ] OMCP-705 Checklista prawna w UI review

## F8 — Dashboard

- [ ] OMCP-801 Scaffold Nuxt 3 + auth
- [ ] OMCP-802 Klucze API, doładowania, faktury
- [ ] OMCP-803 Zużycie i wykresy
- [ ] OMCP-804 Przeglądarka katalogu
- [ ] OMCP-805 UI Connector Studio
- [ ] OMCP-806 Onboarding „skopiuj konfigurację MCP”

## F9 — Hardening i enterprise

- [ ] OMCP-901 🔒 Audit log z łańcuchem hashy, weryfikator, eksport SIEM
- [ ] OMCP-902 k6 w CI pod SLO
- [ ] OMCP-903 🔒 Pentest zewnętrzny i ASVS L2 checklist
- [ ] OMCP-904 SSO (SAML/OIDC), SCIM
- [ ] OMCP-905 Helm chart, obrazy distroless, tryb air-gapped
- [ ] OMCP-906 Dokumentacja zgodności: DORA, NIS2, KNF, RODO
