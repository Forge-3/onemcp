# Zgodność: DORA, NIS2, KNF, RODO — szkic dla klientów regulowanych (OMCP-906, wersja robocza)

> Dokument roboczy do rozmów z bankami i instytucjami finansowymi. Nie jest opinią prawną. Pełne wersje wymagają przeglądu prawnego (F9).

## Co onemcp robi z danymi

| Kategoria                                                             | Gdzie                                              | Retencja (MVP)                      | Uwagi                                                                                                                                                           |
| --------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Konta użytkowników (e-mail, hash hasła scrypt)                        | Postgres                                           | do usunięcia konta                  | RLS per organizacja                                                                                                                                             |
| Klucze API                                                            | Postgres (HMAC-SHA256 + pepper, prefiks)           | do unieważnienia                    | pełny klucz pokazywany raz                                                                                                                                      |
| Klucze BYOK dostawców                                                 | Postgres (AES-256-GCM, DEK per sekret, KEK w KMS)  | do usunięcia                        | nigdy nie wracają do przeglądarki ani logów                                                                                                                     |
| Zdarzenia użycia (capability, koszt, latencja, status)                | Postgres `UsageEvent`                              | bez limitu (do ustalenia: 13 mies.) | **bez treści zapytań i odpowiedzi**                                                                                                                             |
| Wyszukiwania agentów (oczyszczony tekst zapytania, sygnały trafności) | Postgres `SearchEvent`                             | 90 dni                              | tylko administratorzy platformy; opt-out tekstu per org; e-maile, adresy, tokeny i długie liczby usuwane w gateway przed zapisem ([analytics.md](analytics.md)) |
| Treść odpowiedzi upstream                                             | pamięć gatewaya; cache Redis wg `cache_ttl_s`      | sekundy–minuty                      | cache BYOK izolowany per org                                                                                                                                    |
| Audyt                                                                 | Postgres `AuditEvent` (append-only, łańcuch hashy) | bez limitu                          | eksport JSONL do SIEM                                                                                                                                           |
| Ledger                                                                | Postgres (append-only, podwójny zapis)             | wymagany przez prawo podatkowe      | trigger blokuje UPDATE/DELETE                                                                                                                                   |

## DORA (Rozporządzenie 2022/2554)

| Wymóg                                | Jak onemcp wspiera                                                                                 | Status                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Rejestr dostawców ICT (art. 28)      | katalog: każdy dostawca ma `provider`, `tos_url`, `legal.*`, hosty egress; eksport z `/v1/catalog` | ✔ dane dostępne                        |
| Kontrola ryzyka dostawców trzecich   | polityki allow/deny per org; źródła tylko po review człowieka; pinning definicji MCP               | ✔                                      |
| Zarządzanie incydentami (art. 17–19) | audit log z łańcuchem hashy, metryki Prometheus, OTel, alerty (rekoncyliacja, rug-pull MCP)        | ◐ procedura i SLA zgłoszeń do opisania |
| Testy odporności (art. 24–27)        | testy e2e, test chaosu rozliczeń, benchmark, k6                                                    | ◐ TLPT/pentest zewnętrzny w F9         |
| Strategia wyjścia (art. 28 ust. 8)   | wersja on-prem (docker compose / Helm F9), manifesty w git, eksport audytu                         | ◐                                      |

## NIS2 (Dyrektywa 2022/2555, ustawa o KSC)

- Środki zarządzania ryzykiem (art. 21): SSRF guard, RLS, szyfrowanie sekretów, rate limiting, limity wydatków, rotacja kluczy.
- Bezpieczeństwo łańcucha dostaw: lockfile, przypięte wersje (np. dsh), manifesty deklaratywne bez kodu.
- Zgłaszanie incydentów (24 h / 72 h): do wdrożenia procedura operacyjna (F9).

## KNF — komunikat chmurowy (2020, aktualizacje)

- Szacowanie ryzyka i klasyfikacja informacji: onemcp nie przechowuje treści odpowiedzi poza krótkim cache; dane klienta (klucze BYOK) szyfrowane.
- Lokalizacja danych: `Org.region` (domyślnie `eu`); hosting SaaS w UE (decyzja F9: Frankfurt/Warszawa) albo on-prem.
- Prawo audytu i dostępu: eksport audytu JSONL, weryfikacja łańcucha (`/v1/admin/audit/verify`).
- Szyfrowanie: TLS 1.2+ (prod), envelope encryption z KMS klienta (AWS/GCP/Vault — adaptery F9).

## RODO

- Rola: onemcp jest **podmiotem przetwarzającym** dla danych przekazywanych przez agentów klienta; administratorem dla danych kont.
- Minimalizacja: logi zawierają metadane (capability, status, latencja, rozmiar), nie payloady (pino `redact`, zasada AGENTS.md §3).
- Analityka wyszukiwań (OMCP-1302): zapytania agentów są oczyszczane w gateway (identyfikatory zamieniane na znaczniki, limit 160 znaków), przechowywane 90 dni i dostępne tylko dla administratorów platformy. Organizacja może wyłączyć zapis tekstu (opt-out kasuje też dotychczasowy tekst). Best effort: swobodny tekst może zawierać dane osobowe, więc kategoria wymaga uwzględnienia w DPA.
- Źródła z danymi osobowymi (np. KRS — członkowie zarządu) oznaczone w manifeście (`legal.notes`); klient może je wyłączyć polityką.
- DPA, rejestr czynności, DPIA dla klientów regulowanych: do przygotowania (F9).

## Następne kroki

1. Przegląd prawny tego dokumentu i szablon DPA.
2. Procedura zarządzania incydentami + kontakt security (SECURITY.md).
3. Pentest zewnętrzny i ASVS L2 (checklista: [asvs-l2.md](asvs-l2.md)).
