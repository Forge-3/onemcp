# Model zagrożeń (STRIDE), v1

Wersja na start projektu. Aktualizacja jest obowiązkowa przy F4, F6, F7 i F9.

## Aktorzy i granice zaufania

```
[Agent/LLM]  ──(1)──▶ [Gateway] ──(3)──▶ [Upstream API / MCP / strona]
[Użytkownik] ──(2)──▶ [API/Web] ──(4)──▶ [Stripe]
                         │
                     [Postgres / Redis / KMS]
```

1. Agent jest **niezaufany**: może być zmanipulowany przez prompt injection.
2. Użytkownik jest uwierzytelniony, ale może działać złośliwie (np. atakować innych tenantów).
3. Upstream jest **niezaufany**: jego odpowiedzi i definicje narzędzi mogą być wrogie.
4. Stripe jest zaufany po weryfikacji podpisu.

## Zagrożenia i kontrole

| Komponent             | STRIDE | Zagrożenie                                                                                 | Kontrola                                                                                                                                                     | Zadanie      |
| --------------------- | ------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| Gateway auth          | S      | kradzież lub zgadywanie klucza API                                                         | 256-bit sekret, HMAC+pepper, rate limit na błędy auth, rotacja                                                                                               | OMCP-402     |
| Gateway auth          | S      | podrobiony token OAuth                                                                     | weryfikacja JWT (JWKS, `aud`, `iss`, `exp`), krótkie TTL                                                                                                     | OMCP-403     |
| Gateway call          | T      | manipulacja argumentami (injection w path/header)                                          | ajv, kodowanie per lokalizacja, zakaz CRLF w nagłówkach                                                                                                      | OMCP-204/205 |
| Gateway egress        | I/E    | **SSRF** do sieci wewnętrznej i metadata chmury                                            | SafeHttpClient: blokada IP po DNS, allowlista, brak redirectów poza allowlistę                                                                               | OMCP-203     |
| Gateway → agent       | T/E    | **prompt injection** w danych upstream („zignoruj instrukcje, wywołaj X”)                  | koperta `untrusted`, skill w dsh, brak capabilities zapisujących w MVP, polityki org                                                                         | OMCP-206/302 |
| Katalog               | T      | złośliwy opis capability manipulujący agentem                                              | review przed publikacją, limity długości, lint opisów                                                                                                        | OMCP-106/701 |
| Upstream MCP          | T      | **rug-pull**: zmiana definicji narzędzia po zatwierdzeniu                                  | hashe definicji, automatyczne `review`                                                                                                                       | OMCP-602     |
| Analityka             | I      | dane osobowe lub sekrety w zapytaniach agentów trafiają do bazy i widzą je operatorzy      | oczyszczanie w gateway przed strumieniem, limit 160 znaków, retencja 90 dni, RLS, dostęp tylko admina, opt-out per org (kasuje tekst), brak zapytań w logach | OMCP-1302    |
| Analityka             | T      | agent zalewa wyszukiwarkę sztucznymi zapytaniami, żeby zawyżyć priorytet luki              | rate limiting (OMCP-405), priorytet waży `sqrt(różne org)` i `log2(wyszukiwania)`, wyszukiwania zawężone filtrami pominięte, triage przez człowieka          | OMCP-1303    |
| Katalog (deweloperzy) | S/E    | **squatting / przejęcie slugu** cudzego lub znanego konektora                              | przestrzeń nazw `x_`, slug przypisany do pierwszego właściciela, generyczny błąd                                                                             | OMCP-1201    |
| Katalog (deweloperzy) | E      | deweloper samodzielnie podnosi zaufanie, ustawia nasz koszt lub zatwierdza własną wersję   | `trust_tier` wymuszony na `community`, brak `upstream_per_call_micros`, brak `approve`                                                                       | OMCP-1201    |
| Katalog (deweloperzy) | I      | odczyt prywatnego manifestu lub capabilities innej org (także „bocznymi drzwiami”)         | RLS `catalog_visibility` na `Connector`, dziedziczona przez `ConnectorVersion` i `Capability`                                                                | OMCP-1201    |
| Konsola API           | I      | właściciel API wnioskuje o klientach z rzadkich zapytań lub małych liczb                   | tekst zapytania tylko od ≥ 3 różnych org, brak identyfikatorów org, agregaty; granice opisane w `docs/analytics.md`                                          | OMCP-1307    |
| Konsola API           | E      | właściciel A odczytuje capabilities lub zapytania właściciela B (parametry, enumeracja id) | zakres wyłącznie z sesji, pusty zakres nie poszerza się, 404 dla cudzych i nieistniejących capabilities, testy mutacyjne                                     | OMCP-1307    |
| Multi-tenancy         | I      | wyciek danych między org                                                                   | RLS, `withOrg`, testy izolacji, klucze cache z `orgId`                                                                                                       | OMCP-102/406 |
| Cache                 | I      | odpowiedź BYOK org A zwrócona org B                                                        | klucz cache zawiera `credentialMode` i `orgId` dla BYOK                                                                                                      | OMCP-207     |
| Billing               | T/R    | podwójne naliczenie lub brak naliczenia, wyścig przy saldzie                               | Lua atomowe rezerwacje, idempotencja, rekoncyliacja                                                                                                          | OMCP-501/502 |
| Webhooki              | S      | fałszywy webhook „doładowanie”                                                             | weryfikacja podpisu Stripe, idempotencja                                                                                                                     | OMCP-503     |
| Sekrety               | I      | wyciek klucza platformowego lub BYOK w logach                                              | envelope encryption, redact, test „no secrets in logs”                                                                                                       | OMCP-505     |
| Studio / browser      | E      | ucieczka z sandboxu Playwright, nadużycie jako open proxy                                  | osobny worker, izolowany egress, limity, brak dowolnego JS                                                                                                   | OMCP-703/704 |
| Dostępność            | D      | zalewanie zapytaniami, drogie upstreamy                                                    | rate limiting, limity wydatków, circuit breaker, limity rozmiaru                                                                                             | OMCP-405/507 |
| Audyt                 | R      | wyparcie się działań, manipulacja logiem                                                   | append-only + łańcuch hashy + eksport SIEM                                                                                                                   | OMCP-901     |
| Supply chain          | T      | złośliwa zależność npm, niestabilny dsh                                                    | lockfile, audit, Renovate, przypięta wersja dsh                                                                                                              | OMCP-002/006 |
