# TASKS, onemcp

> Format: `- [ ] OMCP-### tytuł`, a pod spodem **DoD** (Definition of Done). Zadanie odhaczamy (`[x]`) dopiero, gdy DoD jest spełniony, a `pnpm -r typecheck && pnpm -r test` przechodzi.
> Fazy i ich cele: [PLAN.md](PLAN.md). Zadania dopisujemy na końcu fazy i nie zmieniamy ID istniejących.
> Legenda: 🔒 security-critical (wymaga review drugiej osoby), 💰 dotyka pieniędzy (wymaga testów idempotencji). `[~]` = zrobione częściowo (braki w „Stan”).
> Stan na 2026-09-26: zrealizowane przez agenta (Claude Code) w PR „onemcp: POC/MVP do demo”. Zadania 🔒/💰 wymagają jeszcze review drugiej osoby.

---

## F0, Inicjalizacja

- [x] OMCP-001 Dokumentacja startowa i szkielet repo
  - DoD: PROJECT_CONTEXT, ARCHITECTURE, PLAN, TASKS, AGENTS, CLAUDE, SECURITY, README, docs/*, root configs, docker-compose.
- [~] OMCP-002 Git i CI
  - DoD: repo na GitLab/GitHub, `.github/workflows/ci.yml` uruchamia `pnpm i --frozen-lockfile`, `format:check`, `lint`, `typecheck`, `test`. Branch protection na `main`.
  - Stan: `.github/workflows/ci.yml` działa na runnerze self-hosted `[self-hosted, Linux, X64]`; testy same stawiają Postgres i Redis w Dockerze, gdy ich brak. Pełniejszy wariant (build, bramka wyszukiwania, walidacja manifestów) w infra/ci/github-ci.yml, do przeniesienia ręcznie (sesja agenta bez uprawnienia `workflow`); branch protection do ustawienia ręcznie.
  - Stan 2026-09-30: `.github/workflows/ci.yml` uruchamia teraz format, lint, build, typecheck, testy, `search:eval`, walidację manifestów i `pnpm audit --prod --audit-level high` (blokuje przy wysokich i krytycznych) oraz osobny job SLO; cotygodniowy job `audit` sprawdza wszystkie poziomy. Dependabot (`.github/dependabot.yml`: npm, github-actions, docker; majory NestJS i Prismy wyłączone z rutynowych PR). Wcześniejszy `infra/ci/github-ci.yml` usunięty jako zastąpiony. Pierwszy przebieg GitHub dla PR #4 zatrzymał się na brakującym `docker-credential-desktop.exe` przed uruchomieniem kroków. Poprawka: jawne kontenery per job, osobny `DOCKER_CONFIG`, dynamiczne porty, inicjalizacja roli RLS i sprzątanie tylko po etykiecie danego joba; testy cyklu życia w `infra/ci/services.test.mjs`. Przebieg GitHub [36695404701](https://github.com/Forge-3/onemcp/actions/runs/36695404701) dla 5ed872a: `check` i `slo` zielone. Branch protection z checkami `check` i `slo` nadal otwarte: API zwraca 403, wymaga wyższego planu dla prywatnego repo.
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

## F1, Katalog i konektory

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

## F2, Gateway MVP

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

## F3, Czat na DeepSeek Harness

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

## F4, Tożsamość i multi-tenancy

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

## F5, Billing i płatne źródła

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
  - Stan 2026-09-30: adapter **Vault Transit** (`KMS_PROVIDER=vault`; KEK nie opuszcza Vaulta, rotacja klucza transit nie psuje danych), `FallbackKms` (Vault + stary klucz lokalny = migracja bez przestoju), narzędzie `pnpm kms:rewrap` (idempotentne, wznawialne, `--dry-run`, zapis dopiero po sprawdzeniu, że nowy szyfrogram się odszyfrowuje, bez materiału kluczy w komunikatach i audycie), produkcja **odmawia startu** z `aws-kms`/`gcp-kms`/nieznanym dostawcą oraz z Vaultem bez `https://` i silnego tokenu. 66 testów w `shared` (fałszywy Vault w procesie, rotacja, awarie, mutacje: 4 z 4 wykryte) i test e2e migracji na bazie. Sprawdzone też ręcznie na żywym Postgresie i fałszywym Vaulcie. **Nie zrobione:** adaptery AWS/GCP KMS oraz uwierzytelnianie AppRole/Kubernetes (dziś token statyczny, wymagany okresowy albo Vault Agent). ADR-0015.
- [x] OMCP-506 💰 Cennik i marża
  - DoD: `pricing` w manifeście (`upstream_per_call_micros`, `per_unit`, `markup_bps`), `estimate` przed wywołaniem, `actual` po nim, raport marży per provider.
- [x] OMCP-507 Limity wydatków i alerty
  - DoD: limity dzienne i miesięczne per org i klucz, błąd `BUDGET_EXCEEDED`, e-mail przy niskim saldzie.
  - Stan: limity dzienne/miesięczne org i klucza + `BUDGET_EXCEEDED`; alert niskiego salda przez log, webhook i SMTP na `Policy.alertEmail`. Krótka dzierżawa Redis wyklucza równoległą wysyłkę; po sukcesie deduplikacja per dzień UTC, błędy SMTP ponawiane. Testy z prawdziwym SMTP: ledger zamiast lustra, równoległa rekoncyliacja, próg i brak konfiguracji, prepaid/postpaid, retry i kontynuacja dla kolejnej org. Ograniczenia dostawy SMTP opisane w docs/billing.md.
- [x] OMCP-508 `onemcp_balance`
  - DoD: saldo, zużycie dziś i w tym miesiącu, limity; odpowiedź < 60 tokenów.

## F6, Upstream MCP i handoff

- [x] OMCP-601 Adapter `mcp-upstream` (Streamable HTTP)
  - Stan: tylko Streamable HTTP przez SafeHttpClient (`safeFetch`).
- [x] OMCP-602 🔒 Pinning hashy definicji narzędzi i automatyczne `review` przy zmianie
- [~] OMCP-603 🔒 Tryb `handoff` z krótkotrwałymi tokenami
  - Stan: handoff tylko dla darmowych narzędzi mcp-upstream bez credentiali; krótkotrwałe tokeny dla BYOK, otwarte.
- [x] OMCP-604 Health checki upstream i degradacja w rankingu
  - Stan: health check tools/list co 60 s → breaker; HTTP-konektory degradowane przez breaker.
- [x] OMCP-605 Decyzja i ADR: upstream stdio (sandbox)
  - Stan: ADR-0008.

## F7, Connector Studio

- [x] OMCP-701 Model danych i workflow draft → review → published
- [~] OMCP-702 Generator manifestu (dsh headless `--profile studio`) z HAR, OpenAPI i dokumentacji
  - Stan: deterministyczne importery OpenAPI/HAR/MCP w Studio; generator przez dsh headless (LLM), otwarte.
- [~] OMCP-703 🔒 Sandbox testowy z izolowanym egress
  - Stan: test w sandboxie przez SafeHttpClient (allowlista, 5 s, 256 KB); izolowany egress sieciowy (osobny worker/sieć), otwarte.
- [ ] OMCP-704 🔒 Adapter `browser` (Playwright worker, limity, izolacja)
  - Stan: nie rozpoczęte (Playwright worker).
- [x] OMCP-705 Checklista prawna w UI review

## F8, Dashboard

- [x] OMCP-801 Scaffold Nuxt 3 + auth
  - Stan: Vue 3 SPA zamiast Nuxt (ADR-0009).
- [x] OMCP-802 Klucze API, doładowania, faktury
- [x] OMCP-803 Zużycie i wykresy
- [x] OMCP-804 Przeglądarka katalogu
- [x] OMCP-805 UI Connector Studio
- [x] OMCP-806 Onboarding „skopiuj konfigurację MCP”

- [x] OMCP-807 Agent demo w dashboardzie
  - DoD: Claude (`AGENT_MODEL`, domyślnie `claude-opus-5`, fallback serwerowy) z wyłącznie 4 meta-narzędziami, wywołania przez gateway tokenem użytkownika, ślad narzędzi w UI, test z fałszywym API modelu.
- [x] OMCP-808 🔒 Sesja dashboardu w ciasteczku `httpOnly` + CSRF (zamiast `localStorage`, ADR-0009), zob. F11
- [x] OMCP-809 🔒 Zaproszenia członków e-mailem (zamiast hasła tymczasowego w odpowiedzi API)
  - Stan: `POST v1/org/members` tworzy zaproszenie i wysyła e-mail przez SMTP (`nodemailer`); nie zwraca hasła ani tokenu; nie można nadać roli `owner`. Token 256 bitów, ważny 7 dni, jednorazowy, w bazie tylko HMAC (z pieprzem); jedno oczekujące zaproszenie na parę org+e-mail (ponowne unieważnia poprzednie); `GET v1/org/invitations`, `DELETE v1/org/invitations/:id` (RLS, 404 dla cudzych); publiczne `GET v1/invitations/preview` i `POST v1/invitations/accept` (jedna odpowiedź dla każdego błędnego linku, limity: 20 zaproszeń na org na godzinę, 30 prób na IP na 5 minut, oba konfigurowalne); nowe konto ustawia hasło, istniejące dołącza samym tokenem (hasła z żądania nie czyta); strona `/accept-invite`. Produkcja odmawia startu bez `SMTP_URL`, z `MAIL_TRANSPORT=log` (link trafiłby do logów) i z nadawcą `@localhost`. 13 testów e2e z prawdziwym serwerem SMTP w procesie (link czytany z wysłanej wiadomości, brak tokenu w odpowiedzi i w logach, HMAC w bazie, jednorazowość, wygasanie, unieważnianie, izolacja org, limity, awaria SMTP), mutacje: hashowanie, wygasanie, rola i zakres unieważniania wykryte. **Znana luka w teście:** usunięcie warunku z atomowej konsumpcji tokenu (`UPDATE ... WHERE acceptedAt IS NULL`) nie wywala testów, bo równoległe żądania i tak nie nakładają się w bazie na tyle, by dwa przeszły wstępne sprawdzenie; kod jest poprawny (sprawdzenie, warunkowy UPDATE i unikalność członkostwa), ale to zabezpieczenie nie jest pokryte testem wyścigu.

## F9, Hardening i enterprise

- [x] OMCP-901 🔒 Audit log z łańcuchem hashy, weryfikator, eksport SIEM
- [x] OMCP-902 k6 w CI pod SLO
  - Stan: skrypt k6 (infra/k6/gateway.js) z progami SLO; uruchamianie w CI potwierdzone.
  - Stan 2026-09-30: `infra/k6/run-slo.sh` startuje prawdziwy gateway na zmigrowanej bazie z opublikowanymi konektorami, robi wywołanie próbne (czytelny błąd konfiguracji zamiast tysiąca porażek) i uruchamia scenariusz `search` z progami p95 < 50 ms, błędy < 1%, checks > 99%. Uruchomione lokalnie: **p95 = 2,91 ms, 0% błędów, 1001 z 1001 sprawdzeń przy 50 żądaniach/s**. Job `slo` przeszedł na GitHubie dla 5ed872a w przebiegu [36695404701](https://github.com/Forge-3/onemcp/actions/runs/36695404701). Scenariusz `call` celowo poza CI (żywy upstream uzależniłby bramkę od cudzej dostępności).
- [~] OMCP-903 🔒 Pentest zewnętrzny i ASVS L2 checklist
  - Stan: samoocena ASVS L2 (docs/asvs-l2.md); pentest zewnętrzny, otwarte.
- [~] OMCP-904 🔒 MFA administratorów, SSO (SAML/OIDC), SCIM
  - DoD części MFA: TOTP z KMS, jednorazowe recovery, limity prób, rozdzielenie tokenów, MFA wymagane dla operatora na produkcji, UI konfiguracji i drugiego kroku, reset z audytem, atomowość audytu zmian czynnika, migracja KMS, testy negatywne i wyścigów.
  - Stan: MFA TOTP wdrożone w kodzie (API i web), wymóg w produkcji bez możliwości wyłączenia, zaszyfrowane sekrety, CAS kroku i atomowe recovery, sesje powiązane z czynnikiem (reset odbiera dostęp starym sesjom), konfiguracja i jednorazowy pokaz kodów w `/security`; `kms-rewrap` obejmuje UserMfa. Testy e2e i kontrole mutacyjne, procedura awaryjna w `docs/mfa.md`, ADR-0016. SSO SAML/OIDC i SCIM pozostają otwarte.
- [~] OMCP-905 Helm chart, obrazy distroless, tryb air-gapped
  - Stan: Dockerfile (runtime + web/nginx), compose z profilem `app`; distroless, Helm, air-gapped, otwarte (embeddingi działają offline).
- [~] OMCP-906 Dokumentacja zgodności: DORA, NIS2, KNF, RODO
  - Stan: szkic docs/compliance.md; przegląd prawny, otwarte.

- [x] OMCP-907 Przegląd gotowości produkcyjnej
  - DoD: `docs/production-readiness.md` rozdziela gotowe funkcje kodu od wymagań ludzi/infrastruktury; wskazuje pentest, DPA/przegląd prawny, CI/branch protection, HA DB/Redis, KMS/rotację, Stripe live, monitoring/dyżury i domenę/SMTP. Bez deklarowania niewykonanych odbiorów.

## F10, Po demo (propozycje)

- [ ] OMCP-1001 Weryfikacja konektorów na żywo (kształty odpowiedzi, limity, `select`) i test kontraktowy konektorów w CI (nagrane odpowiedzi)
  - DoD: dla każdej capability przykład + nagrana odpowiedź; nocny job sprawdza zmiany formatu.
  - Stan: przykłady dla wszystkich 43 capabilities i smoke na żywo (OMCP-1106: 36/36 bez klucza OK). Brakuje: przebiegu z kluczami Etherscan/CoinGecko Pro, nagranych odpowiedzi i nocnego joba.
  - Uwaga 2026-09-30: `pnpm audit --prod` czysty (naprawione 9 podatności: fastify, OpenTelemetry, mysql2 i deepmerge-ts z narzędzi Prismy; override'y w `pnpm-workspace.yaml`, fastify wymuszony na >= 5.12.5, bo NestJS 11 przypina 5.11.3, a poprawka jest tylko w NestJS 12).
- [ ] OMCP-1002 Publikacja paczek `@onemcp/cli` i `@onemcp/dsh-plugin` na npm (provenance)
- [ ] OMCP-1003 Konektor `deepwiki` (mcp-upstream) wygenerowany `import-mcp` i zatwierdzony w Studio
- [~] OMCP-1004 Redis HA (replika + AOF) i test utraty Redis vs outbox (ADR-0007)
  - Stan 2026-09-30: test utraty Redisa na prawdziwym stosie (`FLUSHDB` w trakcie działania): wywołania nie stają (NOINIT → odbudowa z ledgera), wywołanie w locie rozliczone dokładnie raz, a **znaleziony i naprawiony dryf lustra** (odbudowa lustra przed zaksięgowaniem capture zawyżała saldo o kwotę tego capture; rekoncyliacja tylko alarmowała). Naprawa: ta sama rozbieżność w dwóch kolejnych przebiegach + atomowy compare-and-set w stronę ledgera, audyt `billing.mirror_repaired`, alert. 7 testów, 4 mutanty wykryte (bez potwierdzenia dwuprzebiegowego, bez porównania sygnatury, bez CAS, bez audytu). ADR-0007 uzupełniony. **Nie zrobione:** replikacja/HA Redisa (decyzja infrastrukturalna, potrzebna przed SLA) oraz odtwarzanie liczników limitów wydatków po utracie (zerują się).
- [ ] OMCP-1005 Dashboard: edycja limitów kluczy, zakres dat w zużyciu, eksport CSV

## F11, Produkcja MVP (pilotaż u klientów, ADR-0011)

- [x] OMCP-1101 Stack produkcyjny: `deploy/compose.prod.yml`, Caddy (TLS, trzy subdomeny), `.env.production.example`, runbook `docs/deploy.md`
  - DoD: czysta VM z Dockerem → `docker compose -f deploy/compose.prod.yml up -d` daje działające `app.`, `api.`, `mcp.` po HTTPS; migracje i publikacja konektorów jako job; brak seeda demo.
  - Stan: sprawdzone lokalnie z `ONEMCP_DOMAIN=localhost` (certyfikaty lokalnego CA Caddy): wszystkie usługi healthy w `NODE_ENV=production`, bootstrap, logowanie ciasteczkiem `__Host-`, odmowy CSRF, klucz API, MCP `initialize`/`tools/list`/`onemcp_search` przez https, wylogowanie, hasło roli `onemcp_app` z `.env`, `/metrics` zablokowane, backup i odtworzenie do osobnej bazy.
- [x] OMCP-1102 🔒 Twarda konfiguracja produkcyjna api i gateway
  - DoD: `NODE_ENV=production` odrzuca znane sekrety deweloperskie, za krótki klucz KMS, `http://` w publicznych URL-ach i `BILLING_DEMO_TOPUP`; testy negatywne.
- [x] OMCP-808 (z F8) 🔒 Sesja dashboardu w ciasteczku `httpOnly` + CSRF, realizowane w F11
  - Stan: ciasteczko `__Host-omcp_session` (https) / `omcp_session` (dev), `SameSite=Lax`; zapisy z ciasteczkiem wymagają nagłówka `x-onemcp-csrf` i Origin z listy; wylogowanie i zmiana organizacji unieważniają `jti` w Redis; klienci API dalej dostają token (Bearer).
- [x] OMCP-1103 Konfiguracja dashboardu w runtime (`/config.js` z ENV kontenera), jeden obraz `web` dla wszystkich środowisk
- [x] OMCP-1104 🔒 Bootstrap produkcji bez seeda: CLI tworzące administratora platformy i pierwszą organizację
  - DoD: `node packages/db/dist/bootstrap.js --email … --org …` jest idempotentne, hasło nie trafia do logów; test.
- [x] OMCP-1105 Backupy Postgresa (codzienny `pg_dump`, retencja, opcjonalna kopia S3) i procedura odtworzenia sprawdzona w runbooku
- [x] OMCP-1107 💰 Środki przyznawane przez operatora (pilotaż bez Stripe): `POST /v1/admin/orgs/:id/credits`, konto `promo_credit`, audyt, formularz w „Raportach operatora”
  - DoD: tylko administrator platformy; idempotencja po kluczu, także przy równoległych żądaniach; walidacja kwoty; testy negatywne.
- [x] OMCP-1106 Smoke test konektorów na żywo (`pnpm connectors:smoke`), wynik jako raport; część OMCP-1001
  - Stan: każda z 43 capabilities ma przykład w manifeście (zgodny ze schematem wejścia); `onemcp-connector smoke` wywołuje je przez `SafeHttpClient` i raportuje tylko metadane (status, czas, rozmiar, kształt).
  - Wynik na żywo (2026-09-28): **36/36 capabilities bez klucza OK** (HTTP 200, odpowiedź parsuje się, `select` zwraca dane), CoinGecko, DefiLlama, Ethereum RPC, Frankfurter, GLEIF, KRS, NBP, Open-Meteo, Wikipedia. 7 pominiętych czeka na klucze: Etherscan (5) i CoinGecko Pro (2); uruchomić z `CREDENTIAL_ETHERSCAN` / `CREDENTIAL_COINGECKO_PRO`.

- [~] OMCP-1108 🔒 Staging i odbiór operacyjny
  - DoD: wzór `deploy/.env.staging.example`, walidacja bez ujawniania sekretów, izolowana nazwa projektu Compose, instrukcja migracji/bootstrapu dwóch operatorów, weryfikacja MFA/SMTP/Vault i backup/restore. Odbiór środowiska wymaga dostępu i rzeczywistych danych ENV oraz czynności operatorów; bez nich zadanie pozostaje częściowe.
  - Stan: `deploy/staging.mjs init|check|bootstrap`, osobna nakładka Compose, 5 testów negatywnych i instrukcja `docs/staging.md`. Brak rzeczywistego ENV i odbioru operatorów; staging nie jest wdrożony.

## F12, Więcej źródeł i marketplace deweloperów

> Kolejność i uzasadnienie: plan z 2026-09-29 (revenue share od ceny, wypłaty Stripe Connect, moderacja: test automatyczny + ręczny review). Sesja dashboardu w ciasteczku (OMCP-808) jest już na `main`.

- [~] OMCP-1010 Partia konektorów krypto i finanse
  - DoD: ok. 15–20 konektorów tylko do odczytu, każdy z README (`legal.*`), 2–4 zapytaniami PL/EN w `search-eval.jsonl` (recall@5 ≥ 0,9), zweryfikowanymi na żywo kształtami odpowiedzi.
  - Stan: 15 konektorów (binance, coinbase_exchange, kraken, coinpaprika, geckoterminal, dexscreener, mempool_space, solana_rpc, jupiter, fear_greed, world_bank, us_treasury, ecb_data, vies, openfigi), 32 capabilities zweryfikowane na żywo przez `buildRequest` i `selectPath`. Bez konektorów BYOK (FRED, Alpha Vantage, Finnhub: brak kluczy do weryfikacji), SEC EDGAR (wymaga kontaktowego User-Agent) i Blockchair (IP zablokowane przez dostawcę, kod 430). Warunki użycia komercyjnego (ToS) wymagają przeglądu przed publikacją publiczną, `resale_approved` zostaje `false`.
- [x] OMCP-1201 Rozszerzenie manifestu i własność konektorów (ADR)
  - DoD: pola `owner`, `contact`, `support_url`, `source_url`, `version`, `pricing.seller_per_call_micros`, `pricing.revenue_share_bps`; `Connector.ownerOrgId` i `visibility` z RLS; kontrola właściciela przy upsercie po slugu; ADR i aktualizacja threat modelu.
  - Domknięte w OMCP-1403 (zob. niżej): testy izolacji na bazie, wyścig publikacji, ładowanie prywatnych konektorów w gateway, uzupełnienie ADR-0004.
  - Stan: zrobione: pola manifestu (`provider.contact`, `support_url`, `version`, `source_url`, `pricing.seller_per_call_micros`), `Connector.ownerOrgId`/`visibility`/`revenueShareBps` z migracją i RLS (`catalog_visibility`, dziedziczona przez `ConnectorVersion` i `Capability`), przestrzeń nazw `x_`, blokada przejęcia slugu, wymuszone `community`, dokumentacja i threat model, testy jednostkowe. Brakuje: testów izolacji na bazie (prywatny konektor org A niewidoczny dla org B), testu wyścigu publikacji tego samego slugu, ładowania prywatnych konektorów właściciela w gateway (`catalog.service.ts` czyta dziś bez `withSystem`, więc widzi tylko publiczne), ADR.
- [ ] OMCP-1202 🔒 Zgłaszanie API przez deweloperów (import OpenAPI z URL lub treści)
  - DoD: `POST v1/developer/connectors/import` przez `SafeHttpClient`, limity parsera (aliasy YAML, ekspansja `$ref`, rozmiar), weryfikacja własności domeny (DNS TXT lub `/.well-known`), skan opisów pod prompt injection, pinning hashy, workflow draft → review → published z ręcznym approve, testy negatywne (SSRF, squatting slugu, izolacja tenantów).
- [ ] OMCP-1203 💰🔒 Podział przychodu w ledgerze (konto `developer_payable`)
  - DoD: `postCapture` dzieli kwotę na udział dewelopera i platformy, suma 0, idempotencja, zwroty i chargebacki odwracają udział, testy property-based i wyścigu, brak nowych zapytań do Postgresa na ścieżce krytycznej gateway (pomiar w opisie PR).
- [ ] OMCP-1204 Panel dewelopera (`/developer`)
  - DoD: lista własnych konektorów i statusów, zgłoszenie i aktualizacja, wynik testów i weryfikacji domeny, cena, zarobki i historia wypłat; API `v1/developer/*` przez `withOrg`.
- [ ] OMCP-1205 💰🔒 Wypłaty dla deweloperów przez Stripe Connect
  - DoD: onboarding (KYC po stronie Stripe), webhooki z weryfikacją podpisu i idempotencją, cykliczna wypłata po okresie zatrzymania i progu, wypłata nigdy nie przekracza salda z ledgera, testy idempotencji i restartu joba. Wymaga ADR o walucie i VAT oraz zgody prawnej.

## F13, Analityka dla administratorów: użycie API, popyt i luki w katalogu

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
- [x] OMCP-1308 Widok konsoli (admin i deweloper)
  - DoD: zapytania, capabilities, trendy z porównaniem okresów; ten sam komponent dla obu zakresów.
  - Stan: jeden komponent `ConsoleView.vue` dla obu zakresów (trasy `/admin/console` i `/developer/console`, nawigacja „Konsola agentów” dla admina i „Konsola API” dla owner/admin org). Karty (wyświetlenia, kliknięcia, CTR, średnia pozycja z trendami), wykresy dzienne, zakładki Capabilities (z przejściem do zapytań capability) i Zapytania (filtr trendujące, odznaki „nowe” i „trendujące”, nota o progu anonimowości dla właściciela). Sprawdzone w Chromium na jednorazowej bazie: właściciel widzi tylko swoją capability, nie widzi zapytania jednej organizacji ani zapytań konkurenta, `/admin/console` przekierowuje go na `/`; admin widzi wszystko i może wejść w capability dowolnego właściciela.
- [x] OMCP-1309 Dokumentacja konsoli (definicje metryk, prywatność właściciela, próg anonimowości)
  - Stan: sekcja „Konsola wyszukiwania” w `docs/analytics.md` (definicje metryk, zakresy, zasady izolacji, uczciwe granice ochrony) oraz dwa wiersze w `docs/threat-model.md`.

## F14, Pozycjonowanie B2B: kontrolowany dostęp agentów do narzędzi firmy

> Plan z 2026-09-29 (ocena „validate-idea” i porównanie z OpenRouter). **Ta sekcja jest samowystarczalna: przeczytaj ją całą, zanim ruszysz jakiekolwiek zadanie F14.**
>
> **Teza.** Model „jak OpenRouter” (marża od przepływu przez katalog źródeł) nie działa dla onemcp: towar jest niezamienny (każde API inne, każde wymaga umowy resale, `legal.resale_approved` jest wszędzie `false`), większość konektorów to darmowe API bez marży, dystrybucja zależy od małego ekosystemu dsh, a „MCP gateway” oferują już Cloudflare, Kong, Docker i Microsoft. Mocna strona onemcp to bezpieczeństwo i kontrola: pinning hashy definicji narzędzi (F6), koperta `untrusted`, RLS, ledger podwójnego zapisu, audit log z łańcuchem hashy, SSRF guard, prywatne konektory tenanta (`Connector.ownerOrgId`, `visibility`). Nowe pozycjonowanie: **bramka, przez którą firma wpuszcza agentów AI do swoich (prywatnych) narzędzi, z jednym miejscem na uprawnienia, audyt, budżety i ochronę przed złośliwymi definicjami narzędzi.** Publiczny katalog i płatne źródła zostają jako darmowy lejek i społeczność, a przychód ma pochodzić z licencji B2B (plan Team / Enterprise), nie z marży od przepływu.
>
> **Segment wejściowy (wedge):** fintechy i firmy regulowane w UE (DORA, NIS2, RODO, AI Act), 200–5000 osób, mające agentów w pilotażach i brak kontroli nad tym, kto do czego ma dostęp. Kupujący: Head of Platform/AI, CISO, finanse (chargeback kosztów agentów).
>
> **Kolejność i bramki (nie przeskakuj):**
>
> 1. **B0 (OMCP-1401, 1402, 1403):** walidacja z ludźmi i domknięcie fundamentu izolacji. **Bramka B0:** ≥ 4 firmy z potwierdzonym bólem i budżetem, ≥ 2 zgadzają się na pilot. Jeśli bramka nie przejdzie, **zatrzymaj F14 i wróć do człowieka z wynikami**, nie pisz dalej kodu „na zapas”.
> 2. **B1 (OMCP-1404–1407, 1411):** produkt dla design partnerów. **Bramka B1:** ≥ 1 płacący pilot albo podpisany LOI ≥ 1 000 USD/mies.
> 3. **B2 (OMCP-1408–1410, 1412 plus istniejące OMCP-904 SSO/SCIM i OMCP-905 Helm/air-gapped, które są tu na ścieżce krytycznej):** gotowość enterprise. **Bramka B2:** 3 płacących klientów i jedno przejście pełnego security review klienta.
>
> **Poza zakresem (nie rób, dopóki bramka tego nie uzasadni):** dalsze konektory publiczne (pogoda, Wikipedia itp.), resale płatnych API bez pisemnej umowy, Connector Studio z LLM (F7), SOC 2 przed pierwszym płacącym klientem, wypłaty dla deweloperów (OMCP-1203/1205).
>
> **Zasady pracy w tym repo (ważne przy pracy równoległej):** inne sesje agentów edytują to samo drzewo robocze. Stage'uj wyłącznie jawne ścieżki (`git add ścieżka1 ścieżka2`), nigdy `git add -A` ani `git commit -a`. Nie cofaj cudzych niezacommitowanych zmian. Przed commitem `git status --short` i sprawdź, że każdy plik jest Twój. Zadania 🔒/💰 wymagają testów negatywnych (nadużycie, idempotencja, wyścig) i zmian ścieżki krytycznej gateway mierz `pnpm bench` (wynik w opisie PR). Zgodnie z AGENTS.md: ADR dla decyzji architektonicznych (kolejny wolny numer to **0014**, bo 0012 jest zarezerwowany przez landing), dokumentacja projektowa po polsku, kod i commity po angielsku, ID zadania w treści commita (`Refs: OMCP-####`).
>
> **Stan repo w chwili pisania planu (2026-09-29):** gałąź `omcp-1301-analytics`, niezacommitowana praca nad konsolą wyszukiwania (OMCP-1308/1309 otwarte). Prywatne konektory mają model danych i RLS (OMCP-1201 `[~]`), ale **gateway ich nie ładuje** (`apps/gateway/src/catalog/catalog.service.ts` czyta katalog bez `withSystem`, więc widzi tylko publiczne) i brakuje testów izolacji A vs B na bazie. To jest fundament całej tezy B2B.

### B0, walidacja i fundament

- [~] OMCP-1401 Walidacja B2B z ludźmi (zadanie bez kodu, wykonuje człowiek z pomocą agenta)
  - Kontekst: cała F14 stoi na założeniu, że firmy mają realny ból „agenci mają dostęp do narzędzi, a nikt tego nie kontroluje”. Repo tego nie dowodzi. Zadanie agenta: przygotować materiały i po rozmowach zsyntetyzować wyniki, **nie zmyślać wyników rozmów**.
  - DoD: (a) `docs/b2b-validation.md` ze skryptem rozmowy (ile narzędzi/MCP mają podpięte do agentów, kto to dziś kontroluje, co ich zabolało, budżet, jak rozwiązują to dziś i czym by nas zastąpili: własny proxy, Cloudflare, Kong), (b) jednostronicowa oferta pilota 30 dni z LOI na cenę po pilocie (bez dat i cen, które nie zostały ustalone z founderem: zostaw pola do uzupełnienia), (c) tabela wyników z rozmów (firma, rola, ból 0–3, budżet tak/nie, gotowość do pilota, cytat), (d) wniosek względem bramki B0 wprost: przechodzi / nie przechodzi.
  - Stan: przygotowane `docs/b2b-validation.md`: lista czterech kandydatów ze źródłami, skrypt, oferta 30 dni, szkic LOI i tabela. Brak rozmów: 0 potwierdzonych firm i 0 pilotów; bramka B0 nie przechodzi z braku danych. Rozmowy i uzgodnienie warunków prowadzi człowiek.
  - Opcjonalny eksperyment równoległy (resale): mail do 10 płatnych dostawców danych o umowie partnerskiej. Sukces: ≥ 2 pisemne zgody z rabatem hurtowym dającym marżę ≥ 15%. Jeśli nikt się nie zgodzi, model marży od płatnych źródeł jest martwy, odnotuj to w wynikach.
  - Sukces: liczby z bramki B0 (≥ 4 firmy z bólem i budżetem, ≥ 2 na pilot). Czas: 2 tygodnie, koszt < 200 USD.
- [ ] OMCP-1402 ADR-0014 „Pozycjonowanie B2B (kontrolowany dostęp agentów) i model licencji” plus przepisanie dokumentów
  - Zależy od: wyniku OMCP-1401 (do tego czasu ADR ma status `proposed`).
  - DoD: `docs/adr/0014-pozycjonowanie-b2b.md` (kontekst: powody z tezy powyżej, decyzja, konsekwencje, odrzucone alternatywy: OpenRouter-clone, marketplace danych z marżą), zaktualizowane `PROJECT_CONTEXT.md` (jednozdaniowe pozycjonowanie, persony, model biznesowy: Free / Team / Enterprise, marża jako dodatek), `PLAN.md` (dopisz F14 z bramkami), `ARCHITECTURE.md` tylko jeśli zmienia się przepływ. Ceny w ADR oznaczone jako hipotezy do weryfikacji w rozmowach (propozycja startowa: Team ok. 500–1 500 USD/mies., Enterprise ok. 3–10 tys. USD/mies. lub roczna licencja).
- [x] OMCP-1403 🔒 Domknięcie izolacji prywatnych konektorów (dokończenie OMCP-1201)
  - Kontekst: prywatny konektor org A ma być widoczny w `onemcp_search`/`describe`/`call` wyłącznie dla org A, nigdy dla B. `CatalogIndex` w gateway jest współdzielony w pamięci, a ścieżka krytyczna nie może dostać synchronicznego zapytania do Postgresa (AGENTS.md §4).
  - DoD: (a) gateway ładuje konektory prywatne (odczyt w kontekście systemowym, `withSystem`) i filtruje wyniki wyszukiwania oraz `describe`/`call` po `ownerOrgId` sesji, bez nowych zapytań do Postgresa na ścieżce auth → call (zbiór widocznych org trzymany w pamięci i odświeżany przez pub/sub, jak `CatalogIndex`); (b) testy na prawdziwej bazie: prywatny konektor A niewidoczny dla B w search, describe, call, także przy próbie podania cudzego `capability_id` i przy bezpośrednim SQL na roli `onemcp_app`; (c) test wyścigu publikacji tego samego sluga przez dwie org (jedna wygrywa, druga dostaje jednoznaczny błąd, brak przejęcia); (d) test mutacyjny: poszerzenie filtra wywala testy; (e) `pnpm bench` przed i po (A/B, wynik w opisie PR, p95 narzutu bez regresji); (f) ADR lub uzupełnienie ADR-0004 o model widoczności, aktualizacja `docs/threat-model.md`; (g) odhaczenie OMCP-1201 i uzupełnienie jego „Stan”.
  - Stan: (a) gateway ładuje wszystkie opublikowane konektory przez `withSystem` i filtruje `isVisibleTo` w `search`, `describe` i `call` (`CatalogService.get(id, orgId)` ma obowiązkowy parametr org), bez nowych zapytań do Postgresa na ścieżce wywołania; (b) 6 testów RLS na roli `onemcp_app` i 10 testów e2e przez prawdziwy gateway (search, describe, call, cudzy `capability_id`, statystyki wyszukiwań, zmiana widoczności); (c) test wyścigu: jedna org wygrywa, druga dostaje `slug is already taken by another owner`, brak przejęcia, dodatkowo sprawdzenie po `upsert`; (d) mutacje: `isVisibleTo` zawsze true wywala 5 testów, usunięcie filtra w `search` 3, `get()` bez org 3, usunięcie sprawdzenia po `upsert` test wyścigu, osłabienie polityk RLS 3 i 2 testy; (e) `pnpm bench` A/B, 3 przebiegi na tej samej maszynie, średnie p95 przed → po: wyszukiwanie 1,57 → 1,48 ms, wywołanie płatne 3,83 → 3,67 ms, cache hit 3,21 → 3,14 ms; (f) uzupełnienie ADR-0004 i wiersz w `docs/threat-model.md`; (g) OMCP-1201 odhaczone.
  - Pliki startowe: `apps/gateway/src/catalog/catalog.service.ts`, `packages/db/prisma/schema.prisma` (`Connector.visibility`), migracja RLS `catalog_visibility`, `apps/gateway/src/mcp/meta-tools.service.ts`.

### B1, produkt dla design partnerów

- [ ] OMCP-1404 🔒 Własne narzędzia tenanta: wpinanie prywatnego API i serwera MCP przez organizację
  - Zależy od: OMCP-1403 (izolacja), OMCP-1202 (import OpenAPI z URL, jeśli już zrobiony: użyj tej samej ścieżki, nie duplikuj).
  - DoD: `POST v1/org/connectors/import` (OpenAPI z URL/treści oraz `mcp-upstream` z URL serwera MCP) przez `SafeHttpClient`, wynik zawsze `visibility=private` i `ownerOrgId` z sesji (nigdy z body), limity parsera (aliasy YAML, ekspansja `$ref`, rozmiar), pinning hashy definicji, workflow draft → review → published z akceptacją przez admina org, credentiale BYOK per org (OMCP-505, envelope encryption), zakaz adresów prywatnych/link-local także po DNS i redirectach z **wyjątkiem** jawnej allowlisty hostów wewnętrznych ustawianej przez admina platformy dla wdrożeń on-prem/VPC (domyślnie wyłączona, audytowana), testy negatywne (SSRF, squatting sluga, przejęcie cudzego konektora, izolacja tenantów, sekret w logach).
- [ ] OMCP-1405 🔒 Polityki dostępu per agent i zespół
  - Kontekst: dziś są scopes per capability/grupa (F4) i rate limiting. Firma potrzebuje polityk czytelnych dla CISO: „agent X może wywoływać tylko te capabilities”, „akcje zapisujące wymagają zatwierdzenia”.
  - DoD: model `Policy` (RLS, per org) z regułami allow/deny po capability, grupie, tagu i typie skutku (`read` / `write`), przypisanie do klucza API lub agenta, tryb `approval` dla capabilities `write` (wywołanie wstrzymane do zatwierdzenia przez człowieka, timeout, audyt), egzekwowanie w gateway z polityką w pamięci (odświeżaną pub/sub, bez zapytań do Postgresa na ścieżce krytycznej), deny domyślnie dla capabilities `write` bez jawnej reguły, kody błędów zgodne z `docs/meta-tools.md`, testy negatywne (obejście przez inne id, przez alias, przez handoff, wyścig zmiany polityki), `pnpm bench`.
- [ ] OMCP-1406 💰 Budżety i chargeback kosztów agentów
  - DoD: tag kosztu (`agent`, `project`, `team`) na kluczu API zapisywany w usage i ledgerze, budżety per tag (miękki: alert, twardy: odmowa kodem `BUDGET_EXCEEDED` z docs/meta-tools.md), alerty (e-mail/webhook) przy 80% i 100%, raport kosztów per agent/projekt/okres z eksportem CSV, testy idempotencji (redelivery zdarzeń), wyścigu rezerwacji przy budżecie i zgodności sum z ledgerem (suma raportu = suma wpisów). Pieniądze wyłącznie `Money`/bigint.
- [ ] OMCP-1407 🔒 Ochrona przed rug-pull i prompt injection: alerty, przegląd i publiczny benchmark
  - Kontekst: pinning hashy i status `review` istnieją (F6), ale klient musi o zmianie się dowiedzieć, a przewaga musi być **udowodniona**.
  - DoD: (a) alert i wpis audytu przy zmianie definicji narzędzia upstream (kto, kiedy, diff opisu/schematu), capability przechodzi w `review` i nie jest wywoływalna do zatwierdzenia przez admina org; (b) korpus ataków `packages/connector-sdk/test/attacks/` (zmiana opisu po zatwierdzeniu, instrukcje w opisie narzędzia, instrukcje w odpowiedzi upstream, ukryte znaki Unicode, nadmiarowe uprawnienia w schemacie) i komenda `pnpm security:bench` z raportem zaliczone/niezaliczone; (c) `docs/security-benchmark.md` z metodologią, którą można powtórzyć na cudzej bramce (materiał do publikacji i dystrybucji); (d) testy negatywne dla każdego ataku z korpusu.
- [ ] OMCP-1411 Konsola administratora organizacji (widok B2B)
  - Zależy od: OMCP-1403–1407.
  - DoD: widok w `apps/web` dla ról owner/admin: lista agentów/kluczy z tagami, wpięte narzędzia i ich status (`published`/`review`), polityki, koszty i budżety, alerty zmian definicji, kolejka zatwierdzeń akcji `write`; API tylko przez `withOrg`; sprawdzone w prawdziwej przeglądarce (jak OMCP-1304), także poniżej 900 px szerokości.
- [x] OMCP-1413 Nowy wygląd konsoli `apps/web` (spójny z redesignem strony)
  - Źródło: canvas „onemcp — konsola (dashboard)” (Claude Design), styl jak w redesignie landing page.
  - DoD: jasny motyw z tokenami w `apps/web/src/style.css` (tło, karty, linie, akcent, kolory stanów i kategorii), fonty Geist/Geist Mono hostowane lokalnie (CSP `default-src 'self'` bez wyjątków), nowa powłoka (ciemna nawigacja z grupami i saldem, górny pasek z okruszkami, szuflada poniżej 1024 px), wszystkie 19 widoków przestylowane bez zmiany kontraktu API i bez atrap funkcji bez backendu; kontrast tekstu ≥ 4,5:1; `pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm test` zielone; sprawdzone w Chromium (desktop i < 900 px) na trybie demo.
  - Stan: tokeny i klasy (`card`, `btn*`, `chip-*`, `notice-*`, `tbl`, `kpi`, `mark`) w `style.css` w warstwach `base`/`components`; Geist z `@fontsource-variable` (bundlowany przez Vite, bez zmian CSP); nowa powłoka `App.vue` (grupy nawigacji z markerami kategorii, przełącznik org, saldo z `GET v1/billing/balance`, okruszki z `meta.title`, szuflada < 1024 px); nowe komponenty `AuthLayout`, `BrandMark`, `SegControl`, `TabBar`; wszystkie widoki przestylowane na istniejących endpointach (bez nowych API, bez atrap wyszukiwarki i powiadomień). Tony trendów w `lib/analytics.ts` na tokenach motywu, `chevronClip` w `lib/format.ts` z testem. Kontrast policzony dla 19 par kolorów (min. 5,0:1). Sprawdzone w Chromium 1440×960 i 390×844 na lokalnym stosie demo (demo i admin, 19 tras, czat agenta na zamockowanej odpowiedzi, zaproszenie), bez błędów JS. Bramki: format/lint/typecheck zielone, 417 testów.
- [x] OMCP-1414 Marka w projekcie: logo, favicon, ikony, podgląd linków (Open Graph)
  - Źródło: canvas „onemcp — branding i meta” (Claude Design).
  - DoD: nowy znak w `apps/web/brand/` (SVG) i w aplikacji; `favicon.svg`/`.ico`, ikony PWA i apple-touch, `site.webmanifest`; `og.png` 1200 × 630 z odtwarzalnego źródła; meta tagi OG/X w `index.html` z bezwzględnym adresem podstawianym przez Vite i kontener (`ONEMCP_WEB_URL`, walidacja originu); `docs/brand.md`; testy tagów, rozmiarów plików i walidacji adresu.
  - Stan: zrobione. Skrypt `brand:render` (playwright-core) generuje bitmapy z `brand/og.html` i `brand/icon.html`. `40-onemcp-config.sh` renderuje `index.html` z kopii przy każdym starcie, a wartości spoza czystego originu http(s) odrzuca (sprawdzone: poprawny adres, próba wstrzyknięcia HTML, restart z innym adresem). `ONEMCP_WEB_URL` jest w Dockerfile, `docker-compose.yml` i `deploy/compose.prod.yml` (`https://app.<domena>`). Poza zakresem: osobne obrazy OG dla podstron (wymagają renderowania meta po stronie serwera).
  - Weryfikacja przed PR: `vite-ignore` dla canonical i obrazu OG chroni placeholder przed przepisywaniem przez Vite; testy rzeczywistego HTML dev i obu wariantów buildu, sprawdzenie w Chromium 1440 i 390 px.

### B2, gotowość enterprise

> Na ścieżce krytycznej są też istniejące zadania: **OMCP-904** (SSO SAML/OIDC, SCIM: bez tego IT firmy odrzuci zakup), **OMCP-905** (Helm, distroless, air-gapped), **OMCP-903** (pentest zewnętrzny), **OMCP-906** (przegląd prawny zgodności). Nie duplikuj ich, tylko podnieś priorytet po bramce B1.

- [ ] OMCP-1408 Audyt „gotowy dla audytora”
  - DoD: eksport `AuditEvent` per org (JSON/CSV) z zakresem dat, weryfikacja łańcucha hashy dostępna z UI i API (wynik: zgodny / naruszony od wpisu N), raport okresowy „co robiły agenty” (wywołania, koszty, odmowy polityk, zmiany definicji), mapowanie kontroli na DORA/NIS2/ISO 27001 w `docs/compliance.md` z odnośnikami do funkcji, testy: eksport tylko własnej org, brak sekretów i payloadów upstream w eksporcie, wykrycie zmodyfikowanego wpisu.
- [ ] OMCP-1409 Pakiet do security review klienta
  - DoD: `docs/security-review-pack.md` (opis architektury dla CISO, odpowiedzi na typowy kwestionariusz dostawcy, threat model, lokalizacja i retencja danych, lista podprocesorów, wyniki testów), aktualizacja `docs/asvs-l2.md`, zakres i brief pod pentest zewnętrzny (OMCP-903). Bez zmyślania certyfikatów: wszystko, czego nie mamy, oznacz jawnie jako „brak / planowane”.
- [ ] OMCP-1410 Kalkulator ROI oszczędności kontekstu i kosztów
  - DoD: powtarzalny skrypt `pnpm bench:context` mierzący tokeny narzędzi w kontekście modelu dla N podpiętych serwerów MCP wprost vs przez 4 meta-narzędzia onemcp (realne schematy z `connectors/`, tokenizer wskazany w wyniku), wynik w `docs/roi.md` z metodą i ograniczeniami, prosty kalkulator (liczba serwerów, agentów, wywołań dziennie, cena tokenów → oszczędność miesięczna) jako strona w `apps/web` lub arkusz. Liczby tylko zmierzone, bez „typowych” z powietrza.
- [ ] OMCP-1412 💰 Plany i bramkowanie funkcji (Free / Team / Enterprise)
  - Zależy od: wyniku OMCP-1401 i decyzji cenowej z ADR-0014 (nie implementuj cen, które nie zostały potwierdzone z founderem).
  - DoD: model planu per org, flagi funkcji (prywatne konektory, polityki, budżety, SSO, eksport audytu, on-prem) egzekwowane po stronie api/gateway z odpowiednim kodem błędu, faktura miesięczna dla Team/Enterprise przez istniejące faktury postpaid (OMCP-504), testy: brak dostępu do funkcji spoza planu, idempotencja zmiany planu, downgrade nie kasuje danych.
