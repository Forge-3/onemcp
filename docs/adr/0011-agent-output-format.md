# ADR-0011: format odpowiedzi dla agenta — TOON z tabularyzacją i fallbackiem do JSON

- Status: zaakceptowana (2026-09-28) — zadanie OMCP-1006, zmienia kontrakt w [docs/meta-tools.md](../meta-tools.md)

## Kontekst

Wynik każdego meta-narzędzia trafia do kontekstu modelu i płaci za niego klient (priorytet 3 w PROJECT_CONTEXT: oszczędność kontekstu). Do tej pory gateway zwracał zminifikowany JSON. JSON powtarza nazwy kluczy w każdym elemencie tablicy, a nasze typowe odpowiedzi to właśnie tablice obiektów: karty wyszukiwania, notowania, rynki, listy spółek, TVL.

Zmierzyliśmy kandydatów na **13 prawdziwych odpowiedziach** gatewaya (`apps/gateway/test/fixtures/agent-format`, nagrane 2026-09-28 z działającego stacka): `search`, `describe`, `balance` i `call` do CoinGecko, DefiLlama, Ethereum RPC, Frankfurter, GLEIF, KRS, Open-Meteo i Wikipedii. NBP w dniu pomiaru nie odpowiadał (timeout), więc go brak.

Kandydaci: JSON zminifikowany (stan obecny), JSON sformatowany, YAML, TOON (Token-Oriented Object Notation, [toonformat.dev](https://toonformat.dev), implementacja referencyjna `@toon-format/toon` 4.1.1, MIT, bez zależności i bez `eval`), oraz TOON w wariancie onemcp (opisany niżej).

## Wyniki

Tokeny liczone offline tokenizerem `o200k_base` (`gpt-tokenizer`) jako **przybliżenie**. Dokładne liczby dla Claude daje `pnpm --filter @onemcp/gateway bench:format` z ustawionym `ANTHROPIC_API_KEY` (`messages.countTokens`); w środowisku pomiaru klucza nie było. Procent względem JSON zminifikowanego.

| odpowiedź                 | json-min | json-pretty |     yaml | toon (surowy) | **toon (onemcp)** |
| ------------------------- | -------: | ----------: | -------: | ------------: | ----------------: |
| balance                   |       36 |        +47% |      −3% |           −6% |           **−6%** |
| call-coingecko-chart-7d   |     7239 |        +57% |     +49% |          +42% |           **±0%** |
| call-coingecko-markets-20 |     5733 |        +27% |     +14% |          +15% |          **−33%** |
| call-defillama-chains     |     8513 |        +48% |     +20% |          −51% |          **−51%** |
| call-eth-block-latest     |       45 |        +58% |     +11% |           +9% |           **±0%** |
| call-frankfurter-series   |      367 |        +55% |     +19% |           +2% |           **+2%** |
| call-gleif-search         |     2968 |        +44% |     +13% |          +12% |           **±0%** |
| call-krs-orlen            |     8253 |        +11% |      +3% |           −2% |           **−9%** |
| call-open-meteo-3d        |      327 |        +54% |     +24% |          +15% |           **±0%** |
| call-wikipedia-pl         |      797 |        +20% |      +6% |           +5% |           **±0%** |
| describe-3                |      420 |        +51% |     +16% |          +16% |           **±0%** |
| search-ethereum           |      451 |        +36% |     +10% |          +13% |          **−13%** |
| search-kurs-eur           |      250 |        +33% |      +6% |          −13% |          **−13%** |
| **razem**                 |    35399 |    **+37%** | **+20%** |       **±0%** |          **−20%** |

Wnioski z pomiaru:

1. **YAML nie jest tańszy od zminifikowanego JSON** (+20%): wcięcia i powtarzane klucze kosztują więcej niż cudzysłowy i nawiasy. Sformatowany JSON jest najgorszy.
2. **Surowy TOON w sumie nic nie daje** (±0%): połowę mniej tokenów przy tabelach jednorodnych (DefiLlama −51%), ale więcej przy tablicach krotek (`[[ts, cena], …]` +42%) i przy tablicach obiektów, które różnią się jednym polem albo mają zagnieżdżony obiekt (rynki CoinGecko: pole `roi`; karty wyszukiwania: opcjonalne `latency`). Takie tablice TOON zapisuje jako listę, drożej niż JSON.
3. Znaki są tylko przybliżeniem tokenów: tekst bez cudzysłowów tokenizuje się nieco gorzej, więc minimalny zysk w znakach bywa stratą w tokenach.

## Decyzja

1. Domyślny format odpowiedzi to **`toon`** w wariancie onemcp (`encodeForAgent` w `packages/shared/src/agent-format.ts`):
   - **tabularyzacja**: tablica ≥ 2 obiektów, których wartości po spłaszczeniu zagnieżdżonych obiektów do kolumn z kropką (`roi.times`) są prymitywne, dostaje wspólny zestaw kolumn (brakujące pola = `null`). Wtedy TOON zapisuje ją jako nagłówek + wiersze CSV. Kolizja nazw kolumn albo tablica w wierszu → tablica bez zmian;
   - **fallback per odpowiedź**: jeśli TOON nie jest krótszy od JSON o co najmniej 10% znaków, odpowiedź idzie jako zminifikowany JSON. Agent dostaje więc TOON albo JSON, oba czytelne dla modelu.
2. Format wybiera klient: nagłówek `x-onemcp-format: json|toon` albo parametr `?format=` w URL endpointu (dla klientów bez nagłówków). Nieznana wartość → domyślny `toon` (bez błędu na ścieżce krytycznej).
3. **Błędy (`isError`) zawsze w JSON** — są małe, a klienci czytają `error.code`.
4. `max_tokens` w `onemcp_call` liczymy w formacie, który klient faktycznie dostanie (w TOON mieści się więcej wierszy).
5. **Wejście w obu standardach**: `args` w `onemcp_call` przyjmuje obiekt albo tekst JSON/TOON dekodowany do obiektu (limit 8000 znaków). Koperta wywołania zostaje JSON-em (wymóg MCP i API modeli); argumenty to zwykle 10–30 tokenów, więc to wygoda spójności, a nie oszczędność.
6. Nasi klienci, którzy parsują wyniki programowo (playground w dashboardzie, `demo-agent` w CLI, helpery testów), proszą o `json`. Agent w dashboardzie („Agent (demo)”) i plugin dsh dostają domyślny TOON; ślad w UI dekoduje `decodeAgentText`.

Narzut gatewaya bez mierzalnej zmiany (`pnpm bench`, N=300, lokalnie): płatne wywołanie p95 10,8 ms (przed: 12,2 ms), search p95 6,1 ms (przed: 5,1 ms) — różnice w granicach szumu, cel p95 < 15 ms spełniony.

## Konsekwencje

- (+) ~20% mniej tokenów w wynikach narzędzi na naszych realnych odpowiedziach, do −51% przy dużych tabelach; bez regresji > 3% na żadnej odpowiedzi (strażnik w `format.bench.test.ts`).
- (+) Zmiana tylko po stronie odpowiedzi, bez zapytań do bazy; JSON dostępny jednym nagłówkiem.
- (−) **Zmiana kontraktu**: zewnętrzni klienci, którzy parsowali tekst wyniku jako JSON, muszą wysłać `x-onemcp-format: json` (albo użyć dekodera TOON).
- (−) Tabularyzacja zmienia kształt danych w TOON (kolumny z kropką, dopisane `null`) — dla modelu czytelne, ale to nie jest bezstratny zapis JSON.
- (−) Nie zmierzyliśmy wpływu formatu na trafność odpowiedzi modelu na naszych danych (autorzy TOON raportują porównywalną). Do zrobienia przy okazji evali agenta; do tego czasu klient może wymusić `json`.
- (−) Liczby w tabeli pochodzą z tokenizera zastępczego; przed publiczną komunikacją „−20%” powtórzyć pomiar z `ANTHROPIC_API_KEY`.
