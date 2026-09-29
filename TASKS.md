# TASKS — onemcp

> Format: `- [ ] OMCP-### tytuł`, a pod spodem **DoD** (Definition of Done). Zadanie odhaczamy (`[x]`) dopiero, gdy DoD jest spełniony, a `pnpm -r typecheck && pnpm -r test` przechodzi.
> Fazy i ich cele: [PLAN.md](PLAN.md). Zadania dopisujemy na końcu fazy i nie zmieniamy ID istniejących.
> Legenda: 🔒 security-critical (wymaga review drugiej osoby), 💰 dotyka pieniędzy (wymaga testów idempotencji). `[~]` = zrobione częściowo (braki w „Stan”).
> Stan na 2026-09-26: zrealizowane przez agenta (Claude Code) w PR „onemcp: POC/MVP do demo”. Zadania 🔒/💰 wymagają jeszcze review drugiej osoby.

---

## F0 — Inicjalizacja

- [x] OMCP-001 Dokumentacja startowa i szkielet repo
  - DoD: PROJECT_CONTEXT, ARCHITECTURE, PLAN, TASKS, AGENTS, CLAUDE, SECURITY, README, docs/*, root configs, docker-compose.
- [~] OMCP-002 Git i CI
  - DoD: repo na GitLab/GitHub, `.github/workflows/ci.yml` uruchamia `pnpm i --frozen-lockfile`, `format:check`, `lint`, `typecheck`, `test`. Branch protection na `main`.
  - Stan: `.github/workflows/ci.yml` działa na runnerze self-hosted `[self-hosted, Linux, X64]`; testy same stawiają Postgres i Redis w Dockerze, gdy ich brak. Pełniejszy wariant (build, bramka wyszukiwania, walidacja manifestów) w infra/ci/github-ci.yml — do przeniesienia ręcznie (sesja agenta bez uprawnienia `workflow`); branch protection do ustawienia ręcznie.
- [x] OMCP-003 `packages/shared`
  - DoD: pakiet ESM z buildem (`tsc`), eksportuje `Money` (BigInt micro-units, `fromUsd`, `toUsdString`, bez float), `OnemcpError` (kody z docs/meta-tools.md), typy `RequestContext`. Testy Vitest dla `Money`.
- [x] OMCP-004 Scaffold `apps/gateway`
  - DoD: NestJS 11 + Fastify, `GET /healthz`, `GET /readyz` (sprawdza Redis i Postgres), pino z `redact`, konfiguracja przez zod z walidacją ENV przy starcie (fail-fast), Vitest.
- [x] OMCP-005 Scaffold `apps/api`
  - DoD: jak OMCP-004, port `API_PORT`, prefiks `/v1`, globalny exception filter z `correlationId`, helmet, CORS fail-closed.
- [x] OMCP-006 Spike DeepSeek Harness
  - DoD: przeczytane `docs/`, `AGENTS.md` i przykładowe pluginy w repo `deepseek-ai/deepseek-harness`. W `packages/dsh-plugin` działa „hello” plugin (rejestruje narzędzie `onemcp_ping`), podpięty przez `dsh plugin --profile web add "link:$(pwd)"`. `docs/dsh-plugin.md` uzupełniony o realne API (sygnatury, `dsh.bundle.patch`, sposób rejestracji narzędzi, MCP i UI). Wersja dsh przypięta w `package.json`.
  - Stan: spike na dsh 0.1.5-rc.3; wnioski w docs/dsh-plugin.md; profil zweryfikowany `--dump-config` i startem z połączeniem do gatewaya.
- [x] OMCP-007 Lokalna infrastruktura
  - DoD: `docker compose up -d` daje healthy Postgres (z `vector`, `pgcrypto`, `pg_trgm`) i Redis na portach 127.0.0.1:55432 i :56379 (konfigurowalne). `pnpm infra:up` działa. README opisuje reset wolumenów.

## F1 — Katalog i konektory

- [x] OMCP-101 `packages/db`: schemat Prisma v1
  - DoD: modele Org, Provider, Connector, ConnectorVersion, Capability (z `embedding vector(384)` przez `Unsupported`), Credential. Migracja startowa. Seed z jedną org dev.
- [x] OMCP-102 🔒 Helper RLS
  - DoD: `withOrg(orgId, fn)` ustawia `SET LOCAL app.org_id` w transakcji. Polityki RLS na tabelach tenantowych. Test: zapytanie bez `withOrg` na tabeli tenantowej zwraca 0 wierszy.
  - Stan: `withOrg`/`withSystem`, FORCE RLS, rola `onemcp_app` bez BYPASSRLS; testy w packages/db/test/rls.test.ts.
- [x] OMCP-103 `connector-sdk`: schemat manifestu
  - DoD: schemat zod zgodny z docs/connector-manifest.md, eksport JSON Schema (dla edytorów), CLI `onemcp-connector validate <dir>`, testy na poprawnych i błędnych przykładach.
- [x] OMCP-104 Importer OpenAPI 3.x
  - DoD: `onemcp-connector import-openapi <spec> --provider <slug>` generuje manifest z capabilities (operationId → id, parametry → inputSchema, summary → opis). Obsługuje `$ref`. Test na specu CoinGecko.
  - Stan: test na trymowanym specu CoinGecko (fixture), bez pobierania pełnego specu (brak sieci w sesji).
- [~] OMCP-105 Embedder ONNX
  - DoD: `Embedder` w `connector-sdk` lub `shared` (`@huggingface/transformers`, bge-small-en-v1.5), model cache’owany w `EMBEDDINGS_CACHE_DIR`, batch, bench < 10 ms na zapytanie na CPU.
  - Stan: `OnnxEmbedder` (@huggingface/transformers, opcjonalny) + fallback haszujący; bench ONNX < 10 ms niezmierzony (brak dostępu do HF w sesji). Hash: p95 ≈ 0,13 ms.
- [x] OMCP-106 Publikacja konektora
  - DoD: `pnpm connector:publish connectors/<slug>` waliduje, liczy `manifestHash`, zapisuje ConnectorVersion i Capabilities z embeddingami, emituje `catalog:changed`.
- [x] OMCP-107 Konektory startowe
  - DoD: `connectors/coingecko` (free i pro), `connectors/etherscan`, jeden konektor `http-manifest` dla API bez dokumentacji. Każdy ma README z listą capabilities i status `legal.*`.
  - Stan: 11 konektorów (m.in. NBP, EBC, GLEIF, KRS, Open-Meteo, Wikipedia, DefiLlama); `ethereum_rpc` to ręczny http-manifest. Kształty odpowiedzi zweryfikować na żywo (sesja bez dostępu do API zewnętrznych).
- [x] OMCP-108 Zestaw ewaluacyjny wyszukiwania
  - DoD: `packages/connector-sdk/eval/search-eval.jsonl` z ≥ 50 zapytaniami (PL i EN), skrypt liczący recall@1 i recall@5.
  - Stan: 65 zapytań PL/EN; hash embedder: recall@1 ≈ 0,88, recall@5 = 1,00; bramka `pnpm search:eval`.

## F2 — Gateway MVP

- [x] OMCP-201 Endpoint MCP
  - DoD: `POST/GET /mcp` (Streamable HTTP, `@modelcontextprotocol/sdk`), 4 meta-narzędzia zgodne z docs/meta-tools.md (w `balance` stub), test z MCP Inspector opisany w README gatewaya.
- [x] OMCP-202 `CatalogIndex` i `SearchService`
  - DoD: indeks w pamięci (BM25 + cosine + RRF), filtr po statusie i polityce, przeładowanie po `catalog:changed`. recall@5 ≥ 0,9 na eval. p95 < 50 ms przy 10k capabilities (benchmark).
  - Stan: recall@5 = 1,0; bench 10k capabilities: p95 ≈ 13 ms (`bench-search`).
- [x] OMCP-203 🔒 `SafeHttpClient`
  - DoD: undici z pulą per host, blokada prywatnych i link-local adresów oraz metadata (także po rozwiązaniu DNS i przy redirectach), allowlista z manifestu, timeouty, limit rozmiaru odpowiedzi. Testy SSRF (m.in. `169.254.169.254`, `[::1]`, DNS rebinding).
- [x] OMCP-204 Adapter `openapi` / `http-manifest`
  - DoD: budowa requestu z manifestu (path/query/header/body, auth: header/query/bearer), mapowanie błędów upstream na `OnemcpError`, testy z mock serwerem.
- [x] OMCP-205 Walidacja argumentów
  - DoD: ajv, schematy kompilowane raz i cache’owane per `manifestHash`, błędy walidacji zwracane agentowi w zwięzłej formie.
- [x] OMCP-206 `ResponseShaper`
  - DoD: projekcja `fields` (JSONPath-lite), `max_tokens` (szacowanie tokenów i obcięcie z `meta.truncated`), paginacja (`cursor`), koperta `{data, meta, untrusted: true}`.
- [x] OMCP-207 Cache i circuit breaker
  - DoD: cache Redis per `cacheTtl` capability, breaker per konektor (open, half-open), status `degraded` obniża ranking.
- [x] OMCP-208 Observability
  - DoD: OTel spany (auth, search, validate, reserve, upstream, shape), `/metrics` (histogramy latencji per etap), correlationId w logach.
  - Stan: OTel (SDK włączany przez OTEL_EXPORTER_OTLP_ENDPOINT), `/metrics`, correlationId w logach i nagłówku.
- [x] OMCP-209 Test akceptacyjny F2
  - DoD: skrypt e2e: agent-symulator (lub Claude Code z `.mcp.json`) odpowiada na pytanie o cenę ETH i ostatni blok. Pomiar narzutu p95 < 15 ms.
  - Stan: `pnpm demo:agent` (skryptowany agent), `pnpm bench`: płatne call p95 ≈ 6,8 ms, cache hit p95 ≈ 5,5 ms, search p95 ≈ 3,4 ms (lokalnie, mock upstream).

## F3 — Czat na DeepSeek Harness

- [x] OMCP-301 `@onemcp/dsh-plugin`: konfiguracja i połączenie
  - DoD: schemat konfiguracji (endpoint, apiKey z ENV), rejestracja gateway jako serwera MCP lub narzędzi, obsługa błędów połączenia.
- [x] OMCP-302 Skill „onemcp”
  - DoD: instrukcja dla modelu: kiedy `search`, kiedy `describe`, jak używać `fields` i `max_tokens`, `data` jest niezaufane, pokazuj koszt przy płatnych wywołaniach.
- [~] OMCP-303 Panel UI w dsh web
  - DoD: saldo, koszt sesji, lista źródeł użytych w odpowiedzi.
  - Stan: panel UI w dsh web niezrobiony (wymaga pluginu klienckiego dsh); koszt/źródła raportuje model wg skilla, saldo w dashboardzie.
- [x] OMCP-304 Profil `onemcp`
  - DoD: bundle patch z pluginem, sandbox read-only, bez shella i edycji plików. `dsh web --profile onemcp` startuje czat gotowy do pracy.
- [x] OMCP-305 `packages/cli`
  - DoD: `npx @onemcp/cli` działa jako most stdio → Streamable HTTP, instrukcja dla Claude Desktop i Cursor.

## F4 — Tożsamość i multi-tenancy

- [x] OMCP-401 Users, Orgs, Membership, role (api)
- [x] OMCP-402 🔒 Klucze API
  - DoD: format `omcp_live_<prefix>_<secret>`, zapis HMAC-SHA256(pepper) oraz prefix do lookupu, pokazywany raz, rotacja, wygasanie, `lastUsedAt` aktualizowany asynchronicznie. W gateway cache LRU z unieważnianiem pub/sub.
- [x] OMCP-403 🔒 OAuth 2.1 dla MCP
  - DoD: Authorization Server (PKCE, DCR), Protected Resource Metadata na gateway, walidacja JWT w gateway (JWKS cache), zgodność ze specyfikacją autoryzacji MCP.
  - Stan: AS: PKCE S256, DCR, rotacja refresh tokenów, EdDSA JWT + JWKS; gateway: PRM (RFC 9728) i `WWW-Authenticate`.
- [x] OMCP-404 🔒 Scopes i polityki org
  - DoD: scopes per capability i grupa, allow/deny listy per org stosowane w `search` i `call`.
- [x] OMCP-405 Rate limiting
  - DoD: token bucket w Redis (Lua) per org, klucz i capability. Nagłówki i błąd `RATE_LIMITED` z `retry_after`.
  - Stan: token bucket Lua per org, klucz i dostawca; `RATE_LIMITED` z `retry_after_s` (nagłówki HTTP nie dotyczą wyników narzędzi MCP).
- [x] OMCP-406 🔒 Test izolacji tenantów
  - DoD: suite e2e: org A nie widzi kluczy, credentiali, usage ani ledgera org B przez API, gateway i surowy SQL z RLS.

## F5 — Billing i płatne źródła

- [x] OMCP-501 💰 Ledger
  - DoD: `LedgerAccount`, `LedgerEntry` (append-only, trigger blokujący UPDATE i DELETE), `post(tx)` wymusza sumę 0, idempotencja po `idempotencyKey`. Testy property-based (fast-check).
- [x] OMCP-502 💰 Rezerwacje
  - DoD: Lua w Redis (`reserve`, `capture`, `release`) + outbox do Postgresa, sweep wygasłych, rekoncyliacja co minutę z alertem. Test chaosu (kill procesu między reserve i capture).
  - Stan: outbox w Redis Streams zamiast tabeli (ADR-0007); rekoncyliacja co minutę; test chaosu (kill po reserve, redelivery po capture).
- [x] OMCP-503 💰 Stripe prepaid
  - DoD: Checkout Session, webhook z weryfikacją podpisu, idempotencja po `event.id`, obsługa `refund` i `dispute`. Testy ze Stripe CLI (`stripe trigger`).
  - Stan: testy z podpisanymi zdarzeniami (Stripe.webhooks.generateTestHeaderString); Checkout wymaga klucza Stripe (nie testowany na żywo).
- [x] OMCP-504 💰 Postpaid i faktury miesięczne
  - DoD: `billingMode=postpaid`, `creditLimit`, cron agregujący, Stripe Invoice, uzgodnienie w ledgerze.
  - Stan: bez Stripe Invoice na żywo (kod za kluczem); test agregacji i idempotencji.
- [~] OMCP-505 🔒 BYOK i credentiale
  - DoD: envelope encryption (KMS provider: local, AWS, GCP, Vault za interfejsem), wybór credential BYOK > platform, brak kosztu upstream dla BYOK, zero sekretów w logach (test).
  - Stan: local KMS + interfejs; AWS/GCP/Vault jako zaślepki `UnconfiguredKms` (F9).
- [x] OMCP-506 💰 Cennik i marża
  - DoD: `pricing` w manifeście (`upstream_per_call_micros`, `per_unit`, `markup_bps`), `estimate` przed wywołaniem, `actual` po nim, raport marży per provider.
- [~] OMCP-507 Limity wydatków i alerty
  - DoD: limity dzienne i miesięczne per org i klucz, błąd `BUDGET_EXCEEDED`, e-mail przy niskim saldzie.
  - Stan: limity dzienne/miesięczne org i klucza + `BUDGET_EXCEEDED`; alert niskiego salda przez log i webhook — e-mail poza MVP.
- [x] OMCP-508 `onemcp_balance`
  - DoD: saldo, zużycie dziś i w tym miesiącu, limity; odpowiedź < 60 tokenów.

## F6 — Upstream MCP i handoff

- [x] OMCP-601 Adapter `mcp-upstream` (Streamable HTTP)
  - Stan: tylko Streamable HTTP przez SafeHttpClient (`safeFetch`).
- [x] OMCP-602 🔒 Pinning hashy definicji narzędzi i automatyczne `review` przy zmianie
- [~] OMCP-603 🔒 Tryb `handoff` z krótkotrwałymi tokenami
  - Stan: handoff tylko dla darmowych narzędzi mcp-upstream bez credentiali; krótkotrwałe tokeny dla BYOK — otwarte.
- [x] OMCP-604 Health checki upstream i degradacja w rankingu
  - Stan: health check tools/list co 60 s → breaker; HTTP-konektory degradowane przez breaker.
- [x] OMCP-605 Decyzja i ADR: upstream stdio (sandbox)
  - Stan: ADR-0008.

## F7 — Connector Studio

- [x] OMCP-701 Model danych i workflow draft → review → published
- [~] OMCP-702 Generator manifestu (dsh headless `--profile studio`) z HAR, OpenAPI i dokumentacji
  - Stan: deterministyczne importery OpenAPI/HAR/MCP w Studio; generator przez dsh headless (LLM) — otwarte.
- [~] OMCP-703 🔒 Sandbox testowy z izolowanym egress
  - Stan: test w sandboxie przez SafeHttpClient (allowlista, 5 s, 256 KB); izolowany egress sieciowy (osobny worker/sieć) — otwarte.
- [ ] OMCP-704 🔒 Adapter `browser` (Playwright worker, limity, izolacja)
  - Stan: nie rozpoczęte (Playwright worker).
- [x] OMCP-705 Checklista prawna w UI review

## F8 — Dashboard

- [x] OMCP-801 Scaffold Nuxt 3 + auth
  - Stan: Vue 3 SPA zamiast Nuxt (ADR-0009).
- [x] OMCP-802 Klucze API, doładowania, faktury
- [x] OMCP-803 Zużycie i wykresy
- [x] OMCP-804 Przeglądarka katalogu
- [x] OMCP-805 UI Connector Studio
- [x] OMCP-806 Onboarding „skopiuj konfigurację MCP”

- [x] OMCP-807 Agent demo w dashboardzie
  - DoD: Claude (`AGENT_MODEL`, domyślnie `claude-opus-5`, fallback serwerowy) z wyłącznie 4 meta-narzędziami, wywołania przez gateway tokenem użytkownika, ślad narzędzi w UI, test z fałszywym API modelu.
- [x] OMCP-808 🔒 Sesja dashboardu w ciasteczku `httpOnly` + CSRF (zamiast `localStorage`, ADR-0009) — zob. F11
- [ ] OMCP-809 Zaproszenia członków e-mailem (dziś: jednorazowe hasło tymczasowe w odpowiedzi API)

## F9 — Hardening i enterprise

- [x] OMCP-901 🔒 Audit log z łańcuchem hashy, weryfikator, eksport SIEM
- [~] OMCP-902 k6 w CI pod SLO
  - Stan: skrypt k6 (infra/k6/gateway.js) z progami SLO; uruchamianie w CI — otwarte.
- [~] OMCP-903 🔒 Pentest zewnętrzny i ASVS L2 checklist
  - Stan: samoocena ASVS L2 (docs/asvs-l2.md); pentest zewnętrzny — otwarte.
- [ ] OMCP-904 SSO (SAML/OIDC), SCIM
  - Stan: nie rozpoczęte.
- [~] OMCP-905 Helm chart, obrazy distroless, tryb air-gapped
  - Stan: Dockerfile (runtime + web/nginx), compose z profilem `app`; distroless, Helm, air-gapped — otwarte (embeddingi działają offline).
- [~] OMCP-906 Dokumentacja zgodności: DORA, NIS2, KNF, RODO
  - Stan: szkic docs/compliance.md; przegląd prawny — otwarte.

## F10 — Po demo (propozycje)

- [ ] OMCP-1001 Weryfikacja konektorów na żywo (kształty odpowiedzi, limity, `select`) i test kontraktowy konektorów w CI (nagrane odpowiedzi)
  - DoD: dla każdej capability przykład + nagrana odpowiedź; nocny job sprawdza zmiany formatu.
  - Stan: przykłady dla wszystkich 43 capabilities i smoke na żywo (OMCP-1106: 36/36 bez klucza OK). Brakuje: przebiegu z kluczami Etherscan/CoinGecko Pro, nagranych odpowiedzi i nocnego joba.
- [ ] OMCP-1002 Publikacja paczek `@onemcp/cli` i `@onemcp/dsh-plugin` na npm (provenance)
- [ ] OMCP-1003 Konektor `deepwiki` (mcp-upstream) wygenerowany `import-mcp` i zatwierdzony w Studio
- [ ] OMCP-1004 Redis HA (replika + AOF) i test utraty Redis vs outbox (ADR-0007)
- [ ] OMCP-1005 Dashboard: edycja limitów kluczy, zakres dat w zużyciu, eksport CSV

## F11 — Produkcja MVP (pilotaż u klientów, ADR-0011)

- [x] OMCP-1101 Stack produkcyjny: `deploy/compose.prod.yml`, Caddy (TLS, trzy subdomeny), `.env.production.example`, runbook `docs/deploy.md`
  - DoD: czysta VM z Dockerem → `docker compose -f deploy/compose.prod.yml up -d` daje działające `app.`, `api.`, `mcp.` po HTTPS; migracje i publikacja konektorów jako job; brak seeda demo.
  - Stan: sprawdzone lokalnie z `ONEMCP_DOMAIN=localhost` (certyfikaty lokalnego CA Caddy): wszystkie usługi healthy w `NODE_ENV=production`, bootstrap, logowanie ciasteczkiem `__Host-`, odmowy CSRF, klucz API, MCP `initialize`/`tools/list`/`onemcp_search` przez https, wylogowanie, hasło roli `onemcp_app` z `.env`, `/metrics` zablokowane, backup i odtworzenie do osobnej bazy.
- [x] OMCP-1102 🔒 Twarda konfiguracja produkcyjna api i gateway
  - DoD: `NODE_ENV=production` odrzuca znane sekrety deweloperskie, za krótki klucz KMS, `http://` w publicznych URL-ach i `BILLING_DEMO_TOPUP`; testy negatywne.
- [x] OMCP-808 (z F8) 🔒 Sesja dashboardu w ciasteczku `httpOnly` + CSRF — realizowane w F11
  - Stan: ciasteczko `__Host-omcp_session` (https) / `omcp_session` (dev), `SameSite=Lax`; zapisy z ciasteczkiem wymagają nagłówka `x-onemcp-csrf` i Origin z listy; wylogowanie i zmiana organizacji unieważniają `jti` w Redis; klienci API dalej dostają token (Bearer).
- [x] OMCP-1103 Konfiguracja dashboardu w runtime (`/config.js` z ENV kontenera), jeden obraz `web` dla wszystkich środowisk
- [x] OMCP-1104 🔒 Bootstrap produkcji bez seeda: CLI tworzące administratora platformy i pierwszą organizację
  - DoD: `node packages/db/dist/bootstrap.js --email … --org …` jest idempotentne, hasło nie trafia do logów; test.
- [x] OMCP-1105 Backupy Postgresa (codzienny `pg_dump`, retencja, opcjonalna kopia S3) i procedura odtworzenia sprawdzona w runbooku
- [x] OMCP-1107 💰 Środki przyznawane przez operatora (pilotaż bez Stripe): `POST /v1/admin/orgs/:id/credits`, konto `promo_credit`, audyt, formularz w „Raportach operatora”
  - DoD: tylko administrator platformy; idempotencja po kluczu, także przy równoległych żądaniach; walidacja kwoty; testy negatywne.
- [x] OMCP-1106 Smoke test konektorów na żywo (`pnpm connectors:smoke`), wynik jako raport; część OMCP-1001
  - Stan: każda z 43 capabilities ma przykład w manifeście (zgodny ze schematem wejścia); `onemcp-connector smoke` wywołuje je przez `SafeHttpClient` i raportuje tylko metadane (status, czas, rozmiar, kształt).
  - Wynik na żywo (2026-09-28): **36/36 capabilities bez klucza OK** (HTTP 200, odpowiedź parsuje się, `select` zwraca dane) — CoinGecko, DefiLlama, Ethereum RPC, Frankfurter, GLEIF, KRS, NBP, Open-Meteo, Wikipedia. 7 pominiętych czeka na klucze: Etherscan (5) i CoinGecko Pro (2); uruchomić z `CREDENTIAL_ETHERSCAN` / `CREDENTIAL_COINGECKO_PRO`.

## F12 — Więcej źródeł i marketplace deweloperów

> Kolejność i uzasadnienie: plan z 2026-09-29 (revenue share od ceny, wypłaty Stripe Connect, moderacja: test automatyczny + ręczny review). Sesja dashboardu w ciasteczku (OMCP-808) jest już na `main`.

- [~] OMCP-1010 Partia konektorów krypto i finanse
  - DoD: ok. 15–20 konektorów tylko do odczytu, każdy z README (`legal.*`), 2–4 zapytaniami PL/EN w `search-eval.jsonl` (recall@5 ≥ 0,9), zweryfikowanymi na żywo kształtami odpowiedzi.
  - Stan: 15 konektorów (binance, coinbase_exchange, kraken, coinpaprika, geckoterminal, dexscreener, mempool_space, solana_rpc, jupiter, fear_greed, world_bank, us_treasury, ecb_data, vies, openfigi), 32 capabilities zweryfikowane na żywo przez `buildRequest` i `selectPath`. Bez konektorów BYOK (FRED, Alpha Vantage, Finnhub: brak kluczy do weryfikacji), SEC EDGAR (wymaga kontaktowego User-Agent) i Blockchair (IP zablokowane przez dostawcę, kod 430). Warunki użycia komercyjnego (ToS) wymagają przeglądu przed publikacją publiczną, `resale_approved` zostaje `false`.
- [~] OMCP-1201 Rozszerzenie manifestu i własność konektorów (ADR)
  - DoD: pola `owner`, `contact`, `support_url`, `source_url`, `version`, `pricing.seller_per_call_micros`, `pricing.revenue_share_bps`; `Connector.ownerOrgId` i `visibility` z RLS; kontrola właściciela przy upsercie po slugu; ADR i aktualizacja threat modelu.
  - Stan: zrobione: pola manifestu (`provider.contact`, `support_url`, `version`, `source_url`, `pricing.seller_per_call_micros`), `Connector.ownerOrgId`/`visibility`/`revenueShareBps` z migracją i RLS (`catalog_visibility`, dziedziczona przez `ConnectorVersion` i `Capability`), przestrzeń nazw `x_`, blokada przejęcia slugu, wymuszone `community`, dokumentacja i threat model, testy jednostkowe. Brakuje: testów izolacji na bazie (prywatny konektor org A niewidoczny dla org B), testu wyścigu publikacji tego samego slugu, ładowania prywatnych konektorów właściciela w gateway (`catalog.service.ts` czyta dziś bez `withSystem`, więc widzi tylko publiczne), ADR.
- [ ] OMCP-1202 🔒 Zgłaszanie API przez deweloperów (import OpenAPI z URL lub treści)
  - DoD: `POST v1/developer/connectors/import` przez `SafeHttpClient`, limity parsera (aliasy YAML, ekspansja `$ref`, rozmiar), weryfikacja własności domeny (DNS TXT lub `/.well-known`), skan opisów pod prompt injection, pinning hashy, workflow draft → review → published z ręcznym approve, testy negatywne (SSRF, squatting slugu, izolacja tenantów).
- [ ] OMCP-1203 💰🔒 Podział przychodu w ledgerze (konto `developer_payable`)
  - DoD: `postCapture` dzieli kwotę na udział dewelopera i platformy, suma 0, idempotencja, zwroty i chargebacki odwracają udział, testy property-based i wyścigu, brak nowych zapytań do Postgresa na ścieżce krytycznej gateway (pomiar w opisie PR).
- [ ] OMCP-1204 Panel dewelopera (`/developer`)
  - DoD: lista własnych konektorów i statusów, zgłoszenie i aktualizacja, wynik testów i weryfikacji domeny, cena, zarobki i historia wypłat; API `v1/developer/*` przez `withOrg`.
- [ ] OMCP-1205 💰🔒 Wypłaty dla deweloperów przez Stripe Connect
  - DoD: onboarding (KYC po stronie Stripe), webhooki z weryfikacją podpisu i idempotencją, cykliczna wypłata po okresie zatrzymania i progu, wypłata nigdy nie przekracza salda z ledgera, testy idempotencji i restartu joba. Wymaga ADR o walucie i VAT oraz zgody prawnej.

## F13 — Analityka dla administratorów: użycie API, popyt i luki w katalogu

> Plan z 2026-09-29. Decyzja: tekst zapytań wyszukiwania przechowujemy **oczyszczony (bez e-maili, adresów, tokenów, długich liczb), 90 dni**, tylko administratorzy platformy, z opt-outem per org. Kontrakt: `docs/analytics.md` (OMCP-1305).

- [x] OMCP-1301 Diagnostyka wyszukiwania i kalibracja progów „słabego trafienia”
  - DoD: `SearchIndex.queryDetailed` zwraca surowe sygnały (`lexicalHits`, `topBm25`, `topCosine`, `exactId`) i ten sam ranking co `query`; `isWeakMatch` i progi per model (`WEAK_THRESHOLDS`); `pnpm search:calibrate` porównuje zapytania z odpowiedzią (`search-eval.jsonl`) i bez niej (`search-gaps.jsonl`); test pilnuje separacji.
  - Stan: progi z próby 70 + 21 zapytań, na wartościach in-sample (wszystkie luki oflagowane, ok. 4–5% fałszywych alarmów). BM25 rozdziela dobrze, cosinus bge jest ściśnięty (0,54–0,87). Po dodaniu konektorów (np. PR z OMCP-1010) przeliczyć: część „luk” może stać się odpowiadalna, wtedy test to wykaże.
- [x] OMCP-1302 🔒 Zbieranie zdarzeń wyszukiwania (oczyszczanie, strumień, `SearchEvent`, retencja 90 dni, opt-out per org)
  - DoD: `scrubQuery` w `packages/shared` (testy), zdarzenie `search` z gateway do `STREAMS.events` bez zapytań do Postgresa na ścieżce krytycznej (pomiar `pnpm bench`), idempotentny zapis, brak tekstu zapytania w logach, RLS na `SearchEvent`, job retencji, testy negatywne (opt-out, redelivery, izolacja org).
  - Stan: `scrubQuery` (19 testów) w gateway przed strumieniem, `SearchEventMessage`, `SearchEvent` z RLS i migracją (plus `CatalogGap` pod OMCP-1303 i `Org.searchTextAnalytics`), zapis idempotentny po `id`, retencja 90 dni (job dobowy), `PUT v1/admin/orgs/:id/search-analytics` (opt-out kasuje też zapisany tekst i zapisuje audyt), licznik `onemcp_search_total{outcome}`. Test e2e gateway → Redis → worker → Postgres oraz test RLS. Pomiar `pnpm bench` (A/B na tej samej maszynie, 3 przebiegi): wyszukiwanie p95 2,47 → 2,63 ms, wywołanie płatne p95 5,96 → 5,98 ms (szum pomiaru). Gateway ma zapis tylko do Redis (XADD), bez Postgresa. Uwaga: gateway cache'uje ustawienia org do 30 s, więc opt-out działa z tym opóźnieniem.
- [x] OMCP-1303 API analityczne dla administratorów (użycie API, popyt na technologie, zapytania, ranking luk, triage)
  - DoD: `GET v1/admin/analytics/{overview,apis,searches,gaps}` i `PUT gaps/:key` tylko dla `@PlatformAdmin()`, priorytet luki wg udokumentowanego wzoru, audyt zmian statusu, testy RBAC i agregatów.
  - Stan: `GET v1/admin/analytics/{overview,apis,searches,gaps}` i `PUT gaps/:id`, wszystko `@PlatformAdmin()`. `apis` grupuje po dostawcy, capability lub tagu (technologii). Luki: całe zapytania (po odcisku) oraz **terminy**; termin jest luką tylko gdy nie występuje w słowniku katalogu (tytuły, opisy, tagi bieżących capabilities) i występuje głównie w słabych wyszukiwaniach, dzięki czemu słowa ogólne („price”) nie trafiają do rankingu. Zapytania zawężone filtrami lub polityką org są wykluczone. Trend = druga połowa okna względem pierwszej (działa dla 7/30/90 dni). Priorytet: `log2(1+wyszukiwania) × sqrt(1+org) × severity × trend`. Triage z audytem (`catalog.gap_triaged`). Limit: analiza terminów czyta do 50 000 wyszukiwań okna (flaga `truncated`); przy większym ruchu potrzebny rollup.
- [x] OMCP-1304 Widok administratora `/admin/analytics`
  - DoD: zakładki API, Wyszukiwania, Luki; wybór okna 7/30/90 dni; triage (`open|planned|covered|ignored`, `taskRef`).
  - Stan: `AnalyticsView.vue` z kartami podsumowania i zakładkami API (wykres dzienny, grupowanie dostawca/capability/technologia), Wyszukiwania i Luki (terminy oraz zapytania, priorytet, triage ze statusem i numerem zadania). Sprawdzone w prawdziwej przeglądarce (Chromium) na jednorazowej bazie z danymi wygenerowanymi funkcjami gateway: render, przełączanie zakładek i grupowania, zapis triage z zachowaniem numeru zadania, walidacja OMCP-…, brak surowego e-maila i IBAN-u w tabeli wyszukiwań. Znane: (1) terminy z jednego zapytania pojawiają się jako osobne wiersze o identycznych statystykach („stock”, „tesla”); grupowanie współwystępujących terminów to kolejny krok; (2) dashboard nie jest responsywny poniżej ok. 900 px (dotyczy też `/usage` i `/admin/reports`).
- [x] OMCP-1305 Dokumentacja i zgodność analityki
  - DoD: `docs/analytics.md`, ADR, wiersz w `docs/compliance.md` (SearchEvent) i `docs/threat-model.md`.
  - Stan: `docs/analytics.md` (kontrakt zdarzeń, oczyszczanie, słabe trafienie, luki i wzór priorytetu, API, ograniczenia), ADR-0013 (numer 0013, bo landing rezerwuje 0011/0012), wiersz i punkt RODO w `docs/compliance.md`, dwa wiersze w `docs/threat-model.md`. Przed użyciem u klientów regulowanych: przegląd prawny DPA.

### Konsola wyszukiwania (Search Console dla agentów)

> Plan z 2026-09-30. Jedna konsola, dwa zakresy: **administrator platformy widzi wszystko**, **właściciel API (deweloper) tylko swoje capabilities** i zapytania, które do nich prowadzą. Wyświetlenia = capabilities zwrócone przez wyszukiwanie (z pozycją), kliknięcia = wywołanie po wyszukiwaniu, które je zwróciło (okno 10 min, ten sam klucz), CTR, średnia pozycja, trend.

- [x] OMCP-1306 Wyświetlenia i kliknięcia: zapis listy wyników z pozycją i przypisywanie wywołań do wyszukiwań
  - DoD: `SearchEvent.results` (uporządkowane id), tabela `SearchClick` z RLS, przypisanie w workerze (zbiorczo, idempotentnie po id użycia, bez pracy na ścieżce wywołania), testy: okno 10 min, najnowsze wyszukiwanie, brak przypisania między kluczami i organizacjami, kolejność zdarzeń w paczce, redelivery, pełny przepływ przez MCP.
- [x] OMCP-1307 API konsoli z zakresami (admin globalnie, właściciel tylko swoje) i próg anonimowości
  - DoD: `GET v1/admin/console/*` (globalnie) i `GET v1/developer/console/*` (tylko capabilities konektorów z `ownerOrgId` = org użytkownika, rola owner/admin); wyświetlenia, kliknięcia, CTR, średnia pozycja, trend i zapytania trendujące per capability; właściciel widzi tekst zapytania tylko przy ≥ 3 różnych org (inaczej „inne zapytania”), nigdy identyfikatorów org; testy izolacji (właściciel A nie widzi capabilities ani zapytań B, także przez parametry). Zależy od OMCP-1201.
  - Stan: `GET v1/admin/console/{summary,capabilities,queries}` (admin, globalnie) i `GET v1/developer/console/*` (owner/admin org, tylko capabilities konektorów z `ownerOrgId` = org sesji). Zakres wynika wyłącznie z sesji; pusty zbiór capabilities właściciela nigdy nie oznacza „wszystko”; cudza lub nieistniejąca capability daje 404 (bez wyroczni). Właściciel widzi tekst zapytania tylko przy ≥ 3 różnych org (reszta zliczona w `other`), nigdy identyfikatorów org. Pozycja wyszukiwania = najlepsza pozycja capabilities z zakresu; kliknięcia liczone tylko dla capabilities z zakresu. Trending: ≥ 5 wyświetleń i wzrost ≥ 50% (druga połowa okna vs pierwsza) lub nowe zapytanie. Test izolacji (17) zweryfikowany mutacyjnie: poszerzenie zakresu wywala 8 testów, usunięcie progu anonimowości wywala test progu.
- [ ] OMCP-1308 Widok konsoli (admin i deweloper)
  - DoD: zapytania, capabilities, trendy z porównaniem okresów; ten sam komponent dla obu zakresów.
- [ ] OMCP-1309 Dokumentacja konsoli (definicje metryk, prywatność właściciela, próg anonimowości)
