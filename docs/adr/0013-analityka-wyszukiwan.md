# ADR-0013: analityka wyszukiwań agentów: oczyszczony tekst, surowe sygnały trafności i ranking luk

- Status: zaakceptowana (2026-09-30)
- Numer 0013, a nie 0012, bo gałąź landingu (OMCP-810) rezerwuje 0011/0012 w swoich komentarzach.

## Kontekst

Chcemy wiedzieć, których API i technologii agenci używają i **czego szukają, a nie znajdują**, żeby wiedzieć, jakie konektory dodać. `UsageEvent` opisuje tylko udane i nieudane wywołania, a `onemcp_search` niczego nie zapisuje. `docs/compliance.md` obiecuje dziś dane użycia „bez treści zapytań”, a agenci wpisują w wyszukiwarkę słowa użytkownika, więc tekst zapytań może zawierać dane osobowe klientów. Jednocześnie bez tekstu nie da się powiedzieć, czego brakuje.

Wynik wyszukiwania (`SearchIndex.query`) to RRF, czyli wynik rangowy: najlepszy dokument dostaje ok. 0,033 niezależnie od trafności, więc sam nie odróżnia dobrego trafienia od szumu.

## Decyzja

1. **Zapisujemy oczyszczony tekst, 90 dni, tylko dla administratorów platformy.** Oczyszczanie (`scrubQuery`) odbywa się w gateway, zanim tekst trafi do Redisa: e-maile, URL-e, adresy portfeli, hashe, IBAN-y, tokeny, UUID-y i liczby od 5 cyfr są zamieniane na znaczniki, tekst obcinany do 160 znaków.
2. **Opt-out per org** (klienci regulowani): bez tekstu i bez hasha, zostają liczniki i sygnały. Wyłączenie kasuje już zapisany tekst tej org.
3. **Zapisujemy surowe sygnały** (`topBm25`, `topCosine`, `lexicalHits`), a nie tylko flagę „słabe”. Progi zależą od modelu embeddingów i od katalogu, więc muszą dać się przestroić bez ponownego zbierania danych. Progi wyznacza `pnpm search:calibrate` z zapytań z odpowiedzią i bez.
4. **Emisja to jeden `XADD` do Redis Stream**, bez Postgresa na ścieżce żądania (AGENTS.md §4), przez istniejący mechanizm zdarzeń użycia; zapis w workerze API jest idempotentny po `id`.
5. **Luka to termin lub zapytanie, którego katalog nie umie obsłużyć.** Termin liczy się tylko, jeśli nie występuje w słowniku katalogu i występuje głównie w słabych wyszukiwaniach. Wyszukiwania zawężone filtrami lub polityką org są pomijane. Priorytet: `log2(1+wyszukiwania) × sqrt(1+org) × severity × trend`, wzór jawny w `docs/analytics.md`.
6. **Triage** luk (status, numer zadania, notatka) jest w bazie i audytowany, żeby ranking prowadził do konkretnych zadań w TASKS.md.

## Konsekwencje

- (+) administrator widzi popyt na technologie i konkretną listę braków z priorytetem; ranking wskazuje zadania (np. konektory) zamiast zgadywania
- (+) narzut na ścieżce wyszukiwania w granicach szumu pomiaru (p95 2,47 → 2,63 ms, wywołanie płatne bez zmian)
- (+) prywatność jest wymuszona konstrukcją (oczyszczanie na brzegu, retencja, RLS, dostęp admina, opt-out), a nie tylko polityką
- (−) nowa kategoria danych: wymaga aktualizacji DPA i informacji dla klientów przed użyciem u instytucji regulowanych
- (−) oczyszczanie regexami jest best effort; swobodny tekst może zawierać dane osobowe, których nie rozpozna
- (−) kalibracja progów jest przybliżona (mała próba) i wymaga powtórzenia po większych zmianach katalogu; test w `search-diagnostics.test.ts` to wykrywa
- (−) analiza terminów jest leksykalna i czyta do 50 000 wyszukiwań okna; przy większym ruchu potrzebny rollup dzienny i ewentualnie klastrowanie embeddingami zapytań (osobne zadanie)
