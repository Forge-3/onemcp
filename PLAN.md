# PLAN — roadmapa onemcp

> Stan na **2026-09-26 (wieczór)**: wersja **MVP/demo**. F0–F6 zrealizowane (z wyjątkami w TASKS.md oznaczonymi `[~]`), F7 i F8 w zakresie potrzebnym do demo, F9 częściowo (audyt, Docker, szkice zgodności). Scenariusz demo: [docs/DEMO.md](docs/DEMO.md).
> Szczegółowe zadania z Definition of Done są w [TASKS.md](TASKS.md). Ten plik opisuje _fazy i ich cele_.

## Zasady prowadzenia projektu

- Fazy są sekwencyjne, ale F4 (tożsamość) można zacząć równolegle z F3.
- Każda faza kończy się **demo** i spełnionym **kryterium akceptacji**. Bez tego nie przechodzimy dalej.
- Zmiana decyzji architektonicznej = nowy ADR w `docs/adr/`. Zmiana zakresu = aktualizacja tego pliku.
- Bezpieczeństwo i poprawność rozliczeń wchodzą do każdej fazy od początku, a nie dopiero w F9.

---

## F0 — Inicjalizacja `[zrobione; CI do przeniesienia do .github]`

**Cel:** gotowe monorepo, CI i zweryfikowana integracja z DeepSeek Harness.

- szkielet pnpm workspace, `tsconfig.base.json`, prettier, CI (lint, typecheck, test)
- `docker compose` z Postgres 17 + pgvector i Redis 7
- scaffold `apps/gateway`, `apps/api` (NestJS + Fastify), `packages/shared`
- **spike dsh**: sklonować `deepseek-ai/deepseek-harness`, przeczytać `docs/` i `AGENTS.md` repozytorium, zbudować „hello” plugin (Cordis) z `dsh.bundle.patch`, podpiąć przez `dsh plugin --profile web add "link:…"`, przypiąć wersję dsh i spisać wnioski w `docs/dsh-plugin.md`

**Akceptacja:** `pnpm i && pnpm -r typecheck && pnpm -r test` przechodzi lokalnie i w CI. Hello-plugin jest widoczny w `dsh web`.

## F1 — Katalog i konektory `[zrobione]`

**Cel:** umiemy opisać źródło danych i zamienić je w wyszukiwalne capabilities.

- `packages/db`: schemat Prisma (Org, Provider, Connector, ConnectorVersion, Capability, Credential), migracje, helper RLS
- `packages/connector-sdk`: schemat zod manifestu, walidator CLI, importer OpenAPI 3.x → manifest
- generowanie embeddingów (ONNX, lokalnie) i tsvector
- 3 konektory startowe w `connectors/`: CoinGecko (free i pro), Etherscan, jedno API bez dokumentacji (manifest ręczny)
- zestaw ewaluacyjny wyszukiwania (`search-eval.jsonl`: zapytanie → oczekiwana capability)

**Akceptacja:** `pnpm connector:import connectors/coingecko` tworzy opublikowane capabilities z embeddingami. Walidator odrzuca błędny manifest.

## F2 — Gateway MVP `[zrobione]`

**Cel:** agent przez MCP wyszukuje i wywołuje źródła.

- endpoint MCP Streamable HTTP `/mcp` z `onemcp_search`, `onemcp_describe`, `onemcp_call`, `onemcp_balance` (w F2 `balance` jeszcze stub)
- `CatalogIndex` w pamięci (BM25 + wektory + RRF), przeładowywany przez pub/sub
- adaptery `openapi` i `http-manifest`, `SafeHttpClient` (SSRF guard, allowlista, timeouty, limity rozmiaru)
- `ResponseShaper` (projekcja `fields`, `max_tokens`, koperta `untrusted`), cache Redis, circuit breaker
- tymczasowa autoryzacja: statyczny klucz deweloperski z ENV
- metryki i OTel od pierwszego dnia

**Akceptacja:** w MCP Inspector i w Claude Code agent odpowiada „jaka jest cena ETH w USD i ostatni blok Ethereum?” wyłącznie przez onemcp. recall@5 na zestawie eval ≥ 0,9. Narzut p95 < 15 ms w teście lokalnym.

## F3 — Czat na DeepSeek Harness `[zrobione bez panelu UI dsh]`

**Cel:** gotowy czat dla użytkowników końcowych i demo produktu.

- `packages/dsh-plugin`: konfiguracja (endpoint, klucz), rejestracja gateway jako serwera MCP, skill „jak używać onemcp” (search → describe → call, traktowanie `data` jako niezaufanej)
- panel UI w dsh web: saldo, koszt ostatnich wywołań, lista użytych źródeł
- profil `onemcp` (bundle patch) z sensownymi ustawieniami domyślnymi (sandbox read-only, bez shella)
- `packages/cli`: most stdio dla klientów bez Streamable HTTP

**Akceptacja:** `dsh web --profile onemcp`, rozmowa o danych on-chain, odpowiedź zbudowana z danych onemcp, koszt widoczny w panelu.

## F4 — Tożsamość i multi-tenancy `[zrobione]`

**Cel:** prawdziwi użytkownicy i organizacje, bez przecieków między nimi.

- users, orgs, membership, role
- klucze API (`omcp_live_` / `omcp_test_`, hash + pepper, pokazywane raz, rotacja, wygasanie)
- OAuth 2.1 Authorization Server zgodny ze specyfikacją autoryzacji MCP (PKCE, dynamic client registration, protected resource metadata)
- scopes per capability i grupa, Postgres RLS na wszystkich tabelach tenantowych
- rate limiting per org, klucz i capability (Redis token bucket)

**Akceptacja:** testy e2e pokazują, że klucz org A nie widzi zasobów ani kosztów org B (także przy próbach bezpośrednio w SQL). Klient MCP loguje się przez OAuth.

## F5 — Billing i płatne źródła `[zrobione; Stripe do weryfikacji na koncie testowym]`

**Cel:** unifikacja płatności działa end-to-end.

- ledger podwójnego zapisu (append-only, BigInt micro-units, idempotencja)
- rezerwacje (Redis Lua + outbox do Postgresa), capture/release, sweep wygasłych, rekoncyliacja
- Stripe Checkout (prepaid), webhooki (podpis, idempotencja po `event.id`), obsługa zwrotów i chargebacków
- postpaid: `creditLimit`, miesięczna agregacja, Stripe Invoicing
- BYOK: `Credential` z envelope encryption, wybór credential przy wywołaniu (BYOK > platform)
- limity wydatków (dzienny i miesięczny per org i klucz), alerty niskiego salda
- cennik w manifeście: `upstream_per_call_micros`, `per_unit` i `markup_bps`, raport marży

**Akceptacja:** scenariusz „doładuj $10 → 100 płatnych wywołań Etherscan/CoinGecko Pro → saldo, ledger i UsageEvents się zgadzają co do micro-unit”. Test chaosu (kill gateway w trakcie wywołania) nie gubi ani nie dubluje naliczeń.

## F6 — Agregacja zewnętrznych serwerów MCP i handoff `[zrobione; handoff BYOK otwarty]`

- adapter `mcp-upstream` (Streamable HTTP; stdio tylko w izolowanym sandboxie/kontenerze)
- import narzędzi upstream → capabilities, **pinning hashy definicji** (zmiana oznacza status `review`)
- tryb `handoff` z krótkotrwałymi tokenami dla capabilities darmowych i BYOK
- health checki i automatyczna degradacja w rankingu

**Akceptacja:** zewnętrzny serwer MCP (np. publiczny serwer dokumentacji) dostępny przez `onemcp_search`. Symulowana zmiana opisu narzędzia blokuje je do review.

## F7 — Connector Studio `[częściowo: importery + review; bez LLM i adaptera browser]`

**Cel:** dodanie źródła bez dokumentacji albo bez API w minutach.

- wejścia: URL dokumentacji, spec OpenAPI, plik HAR, adres strony
- subagent (dsh w trybie headless, `--profile studio`) generuje manifest i testowe wywołania
- sandbox testowy (izolowany egress), diff względem poprzedniej wersji, workflow review → publish
- adapter `browser` (Playwright w osobnym workerze, kolejka BullMQ, twarde limity czasu i pamięci) dla stron bez API
- checklista prawna w manifeście (`legal.*`)

**Akceptacja:** z nagrania HAR nieudokumentowanego API powstaje opublikowany konektor bez pisania kodu, zatwierdzony przez człowieka.

## F8 — Dashboard (apps/web) `[zrobione w wersji SPA]`

- Nuxt 3: logowanie, organizacja, klucze API, doładowania, faktury, zużycie (wykresy), katalog (przeglądarka capabilities), Studio (UI dla F7), ustawienia polityk
- onboarding: „skopiuj konfigurację MCP dla Claude, Cursor i dsh”

**Akceptacja:** nowy użytkownik bez pomocy przechodzi rejestrację, doładowanie, utworzenie klucza i pierwsze wywołanie z czatu.

## F9 — Hardening i enterprise `[częściowo]`

- audit log z łańcuchem hashy i weryfikatorem, eksport do SIEM
- k6 w CI pod SLO, profilowanie, tuning
- zewnętrzny pentest, threat model v2, OWASP ASVS L2 checklist
- SSO (SAML/OIDC), SCIM, polityki org (allowlista źródeł, regiony danych)
- pakiet on-prem: obrazy distroless, Helm chart, tryb air-gapped (lokalne embeddingi już są), KMS klienta
- dokumentacja zgodności: DORA (rejestr dostawców ICT, incydenty), NIS2, rekomendacje KNF dotyczące chmury, RODO (DPA, rejestr czynności)

**Akceptacja:** SLO spełnione w k6 przy docelowym RPS. Raport pentestu bez podatności high i critical. Instalacja on-prem z Helm na czystym klastrze.

---

## Ryzyka

| Ryzyko                                                                      | Wpływ           | Mitygacja                                                                                                                                            |
| --------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ToS i licencje dostawców**: odsprzedaż API i scraping mogą być zabronione | wysoki (prawny) | umowy resellerskie przed publikacją płatnego konektora, pole `legal.resale_approved`, analiza prawna scrapingu, domyślnie BYOK dla niepewnych źródeł |
| **DeepSeek Harness w developer preview**: API pluginów może się łamać       | średni          | przypięta wersja, cienki adapter, cała logika w gateway, test kontraktowy pluginu w CI                                                               |
| **Prompt injection** z odpowiedzi upstream                                  | wysoki          | koperta `untrusted`, review opisów, brak akcji zapisu w MVP, pinning hashy                                                                           |
| **Jakość wyszukiwania** przy dużym katalogu                                 | średni          | zestaw eval, recall@5 jako bramka CI, reranking, feedback z wywołań                                                                                  |
| **Błędy rozliczeń**                                                         | wysoki          | ledger podwójnego zapisu, idempotencja, rekoncyliacja, testy chaosu                                                                                  |
| **Latencja** Redis/Postgres na ścieżce krytycznej                           | średni          | cache w pamięci, asynchroniczne zapisy przez outbox, k6                                                                                              |
| **Nadużycia** (karty kradzione, scraping przez nas)                         | średni          | Stripe Radar, limity dla nowych kont, KYC dla postpaid                                                                                               |

## Otwarte decyzje (do rozstrzygnięcia przed fazą)

- ~~F2: reranker~~ — rozstrzygnięte: RRF wystarcza (ADR-0010).
- F5: opłata platformowa dla BYOK (tak/nie, ile).
- F5: waluta rozliczeń (USD vs PLN/EUR) i VAT (Stripe Tax).
- ~~F6: upstream MCP stdio~~ — rozstrzygnięte: tylko Streamable HTTP, stdio po izolowanym runnerze (ADR-0008).
- F9: region hostingu SaaS (UE: Frankfurt/Warszawa) i dostawca KMS.
