# Analityka dla administratorów: użycie API, popyt i luki w katalogu

Kontrakt funkcji z OMCP-1301…1304. Decyzja i uzasadnienie: [ADR-0013](adr/0013-analityka-wyszukiwan.md). Dane osobowe i retencja: [compliance.md](compliance.md).

## Po co

Administrator platformy ma odpowiadać na trzy pytania:

1. **Co jest używane?** Które API i capabilities, jak często, przez ile organizacji, z jakim odsetkiem błędów i latencją.
2. **Czego jest popyt?** Jakie technologie (tagi capabilities) rosną, a jakie zamierają.
3. **Czego brakuje?** Czego agenci szukają w `onemcp_search`, a katalog nie umie odpowiedzieć. To jest lista konektorów do dodania.

## Co zbieramy

Każde wywołanie `onemcp_search` emituje jedno zdarzenie `search` (Redis Stream `omcp:stream:events`, tylko `XADD`, bez Postgresa na ścieżce żądania). Worker API zapisuje je idempotentnie po `id` do `SearchEvent`.

| Pole                                  | Znaczenie                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| `orgId`, `keyId`                      | kto pytał (dane tenantowe, RLS)                                                             |
| `queryNorm`                           | **oczyszczony** tekst zapytania (patrz niżej); `null`, gdy org wyłączyła analitykę tekstu   |
| `queryHash`                           | odcisk tokenów zapytania (kolejność i odmiana słów nie mają znaczenia); `null` przy opt-out |
| `resultCount`, `topId`                | ile wyników zwrócono i który był pierwszy                                                   |
| `topBm25`, `topCosine`, `lexicalHits` | **surowe** sygnały trafności (zob. „Słabe trafienie”)                                       |
| `weak`, `filtered`                    | pochodne: czy trafienie jest słabe; czy agent lub polityka org zawęziły wyszukiwanie        |
| `latencyMs`, `model`                  | czas wyszukiwania i model embeddingów (progi są per model)                                  |

Zdarzeń wyszukiwania **nigdy** nie ma w logach aplikacji (test w `apps/api/test/search-analytics.e2e.test.ts`).

## Oczyszczanie tekstu (`scrubQuery`)

Agenci wpisują w wyszukiwarkę to, co powiedział użytkownik, więc zapytanie może zawierać dane osobowe lub sekrety. `scrubQuery` (`packages/shared/src/scrub.ts`) działa **w gateway, zanim tekst trafi do Redisa**, więc surowe zapytanie nie opuszcza procesu.

Zamienia na znaczniki: e-maile (`<email>`), URL-e (`<url>`), adresy portfeli (hex `0x…`, bech32, base58) i hashe (`<addr>`), IBAN-y (`<iban>`), UUID-y (`<id>`), tokeny i klucze (JWT, długie ciągi mieszające litery i cyfry: `<token>`), liczby od 5 cyfr (telefony, PESEL, NIP: `<num>`). Ponadto: małe litery, usunięcie znaków sterujących, zwinięcie spacji, obcięcie do 160 znaków (bez połowy znacznika na końcu).

Zostają słowa opisujące potrzebę: `balance of <addr> on polygon`. To metoda **best effort**: swobodny tekst może nadal zawierać np. nazwisko, dlatego obowiązują też krótka retencja, dostęp tylko dla administratorów i opt-out (niżej).

## Retencja, dostęp, opt-out

- **Retencja:** 90 dni (`SEARCH_RETENTION_DAYS`); job dobowy w `WorkersService.purgeSearchEvents`.
- **Dostęp:** tylko administratorzy platformy (`@PlatformAdmin()`); członkowie organizacji nie widzą zapytań innych org. Tabela ma RLS jak inne dane tenantowe.
- **Opt-out per org** (np. klienci regulowani): `PUT v1/admin/orgs/:orgId/search-analytics` z `{ "enabled": false }`. Wyłączenie **kasuje też już zapisany tekst i hash** tej org (zostają liczniki i sygnały) i zapisuje wpis audytu. Gateway cache'uje ustawienia org do 30 s.

## Słabe trafienie

Wynik `SearchIndex.query` to RRF, czyli **wynik rangowy**: najlepszy dokument dostaje ok. 0,033 niezależnie od tego, czy jest trafny. Do wykrywania luk nie nadaje się, dlatego `queryDetailed` zwraca surowe sygnały: `topBm25` (najlepszy wynik leksykalny), `topCosine` (najlepsze podobieństwo semantyczne), `lexicalHits`.

Reguła (`isWeakMatch`): trafienie jest słabe, gdy **oba** sygnały są niskie (`topCosine < progCosine` i `topBm25 < progBm25`); dokładny id capability nigdy nie jest słaby; brak wyników to zawsze luka. Progi są **per model embeddingów** (`WEAK_THRESHOLDS`, ONNX i haszujący mają różne rozkłady) i pochodzą z `pnpm search:calibrate`, który porównuje zapytania z odpowiedzią (`eval/search-eval.jsonl`) z zapytaniami bez pokrycia (`eval/search-gaps.jsonl`).

Surowe sygnały są zapisywane obok flagi `weak`, więc progi można przestroić bez ponownego zbierania danych.

**Kalibracja jest przybliżona:** próba to kilkadziesiąt zapytań, a progi leżą przy skraju rozkładu luk. BM25 rozdziela dobrze, a cosinus modelu bge jest ściśnięty (0,54–0,87), więc niewiele wnosi. Po każdej większej zmianie katalogu uruchom `pnpm search:calibrate`. Test `search-diagnostics.test.ts` wykryje, że dawna „luka” stała się odpowiadalna: przenieś takie zapytanie z `search-gaps.jsonl` do `search-eval.jsonl` i przelicz progi.

## Luki w katalogu

Ranking opiera się na wyszukiwaniach `weak` i `NOT filtered` (zawężone filtrami agenta lub polityką org nie mówią nic o katalogu). Dwa widoki:

- **Zapytania**: grupowane po `queryHash`. Pokazują całe potrzeby („tesla stock price”).
- **Terminy**: pojedyncze słowa z zapytań. Termin jest luką, gdy (a) **nie występuje w słowniku katalogu** (tytuły, opisy, tagi i id bieżących capabilities), oraz (b) występuje głównie w słabych wyszukiwaniach (≥ 60%, co najmniej 2 razy). To odsiewa słowa ogólne („price”) i wskazuje brakującą technologię („stock”, „nft”, „polygon”).

**Priorytet:**

```
priorytet = log2(1 + wyszukiwania) × sqrt(1 + różne_org) × severity × trend
```

| Składnik     | Znaczenie                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------- |
| wyszukiwania | ile razy agenci o to pytali (skala logarytmiczna, żeby jeden szum nie dominował)               |
| różne_org    | ile organizacji pytało (pierwiastek: szerokość popytu waży więcej niż jeden gorliwy klient)    |
| severity     | 1,0 dla braku wyników, 0,6 dla słabego trafienia (średnia ważona po wyszukiwaniach)            |
| trend        | 1 + wzrost, w przedziale 1–2: druga połowa okna względem pierwszej; spadek nie karze poniżej 1 |

Pierwiastek z liczby organizacji ogranicza też wpływ jednego agenta, który zalewa wyszukiwarkę sztucznymi zapytaniami. Progi etykiet w UI: ≥ 15 wysoki, ≥ 6 średni, poniżej niski.

**Triage** (`PUT v1/admin/analytics/gaps/:id`): status `open`, `planned`, `covered` lub `ignored`, opcjonalny numer zadania (`OMCP-1010`) i notatka; zmiana jest audytowana (`catalog.gap_triaged`). Domyślnie lista pokazuje `open` i `planned`.

## API (tylko administrator platformy)

| Endpoint                                                             | Zwraca                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET v1/admin/analytics/overview?days`                               | wywołania, aktywne org, błędy, cache, p95, koszt, wyszukiwania, odsetek chybionych, seria dzienna |
| `GET v1/admin/analytics/apis?days&groupBy=provider\|capability\|tag` | użycie i popyt per dostawca, capability lub technologia (tag), z trendem                          |
| `GET v1/admin/analytics/searches?days&limit`                         | najczęstsze oczyszczone zapytania z odsetkiem chybionych i najlepszym wynikiem                    |
| `GET v1/admin/analytics/gaps?days&status&limit`                      | ranking luk (zapytania i terminy) ze statusem triage                                              |
| `PUT v1/admin/analytics/gaps/:id`                                    | zmiana statusu, zadania i notatki luki                                                            |

Okno `days` to 1–90 (domyślnie 30). Widok: `/admin/analytics` w dashboardzie.

## Ograniczenia

- Terminy z jednego zapytania pojawiają się jako osobne wiersze o zbliżonych statystykach („stock”, „tesla”). Grupowanie współwystępujących terminów to kolejny krok.
- Analiza terminów czyta do 50 000 wyszukiwań okna (najnowsze); odpowiedź ma flagę `truncated`. Przy większym ruchu potrzebny jest rollup dzienny.
- Terminy są leksykalne (bez klastrowania semantycznego), a słownik katalogu cache'uje się na 5 minut.
- Oczyszczanie regexami nie wyłapie każdej danej osobowej w swobodnym tekście.
