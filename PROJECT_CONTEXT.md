# PROJECT_CONTEXT — onemcp

> Dokument „dlaczego i dla kogo”. Techniczne „jak” jest w [ARCHITECTURE.md](ARCHITECTURE.md), kolejność prac w [PLAN.md](PLAN.md), bieżące zadania w [TASKS.md](TASKS.md).

## 1. Jednym zdaniem

**onemcp to „Google dla AI” nad narzędziami i danymi.** Agent zadaje pytanie o to, czego potrzebuje. onemcp znajduje właściwe źródło (serwer MCP, API, stronę), wywołuje je bezpiecznie i szybko, rozlicza koszt z jednego salda i oddaje agentowi tylko te dane, których potrzebuje.

## 2. Problem

1. **Eksplozja kontekstu.** Każdy podpięty serwer MCP wrzuca do kontekstu modelu wszystkie swoje narzędzia z pełnymi schematami. Przy 10–20 serwerach to dziesiątki tysięcy tokenów, zanim agent zrobi cokolwiek. Rośnie koszt i opóźnienie, a trafność wyboru narzędzia spada.
2. **Większość źródeł nie ma MCP.** Wiele API nie ma serwera MCP, część nie ma dokumentacji, a niektóre strony w ogóle nie mają API. Każdy zespół pisze te same integracje od nowa.
3. **Fragmentacja płatności.** Dane wysokiej jakości (blockchain, rynki, rejestry) są płatne. Agent korzystający z 8 źródeł to 8 kont, 8 kluczy, 8 faktur i 8 różnych limitów.
4. **Bezpieczeństwo i zgodność.** Instytucje finansowe nie mogą pozwolić agentowi łączyć się z dowolnym serwerem MCP z internetu. Potrzebują kontroli, audytu, izolacji i przewidywalności.

## 3. Rozwiązanie

- **Mały, stały interfejs dla agenta**: cztery meta-narzędzia (`onemcp_search`, `onemcp_describe`, `onemcp_call`, `onemcp_balance`) zamiast setek narzędzi. Szczegóły w [docs/meta-tools.md](docs/meta-tools.md).
- **Wyszukiwarka capabilities**: hybrydowe wyszukiwanie (pełnotekstowe + wektorowe) po znormalizowanym katalogu. Zwraca krótkie „karty” zamiast pełnych schematów.
- **Pośrednik albo przekierowanie**:
  - _proxy_: onemcp wywołuje źródło, nalicza koszt, przycina i normalizuje odpowiedź,
  - _handoff_: dla źródeł darmowych lub BYOK onemcp może przekazać agentowi bezpośrednie połączenie z krótkotrwałym tokenem.
- **Konektory bez kodu**: deklaratywny manifest ([docs/connector-manifest.md](docs/connector-manifest.md)). Obsługuje OpenAPI, API bez dokumentacji (np. na podstawie nagrania HAR), zewnętrzne serwery MCP i strony bez API.
- **Connector Studio**: AI pomaga wygenerować manifest dla nowego źródła, a człowiek go zatwierdza.
- **Unifikacja płatności**: jedno saldo (prepaid przez Stripe) albo faktura miesięczna dla firm. Klucze do płatnych źródeł są po naszej stronie. Kto chce, podpina własny klucz (BYOK).
- **Czat**: plugin do [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) daje gotowy interfejs czatu, który korzysta z onemcp ([docs/dsh-plugin.md](docs/dsh-plugin.md)).

## 4. Dla kogo (persony)

| Persona                               | Potrzeba                                                          | Co dostaje                                                                          |
| ------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Deweloper agenta** (startup, indie) | szybko dać agentowi dostęp do wielu źródeł bez pisania integracji | jeden endpoint MCP, darmowy tier i prepaid                                          |
| **Fintech / zespół danych**           | dane on-chain i rynkowe z wielu płatnych API, niska latencja      | jedno saldo, cache, SLO, BYOK dla własnych kontraktów                               |
| **Bank / instytucja regulowana**      | kontrola, audyt, izolacja, dane w UE, później on-prem             | allowlisty źródeł per organizacja, audit log, SSO, faktura, instalacja on-prem (F9) |
| **Operator onemcp (my)**              | szybkie dodawanie źródeł, kontrola marży                          | Connector Studio, panel admina, ledger                                              |

## 5. Model biznesowy

- **Prepaid** (Stripe Checkout): użytkownik doładowuje kredyty. Każde płatne wywołanie zdejmuje z salda `koszt upstream + marża`.
- **Postpaid** (organizacje): miesięczna faktura (Stripe Invoicing) z limitem kredytowym ustalonym w umowie.
- **BYOK**: użytkownik podpina własny klucz do źródła. Nie naliczamy kosztu upstream, tylko ewentualną opłatę platformową za wywołanie (do ustalenia).
- **Darmowe źródła**: dostępne w limicie darmowego tieru (rate limit), bez naliczania.
- **Enterprise / on-prem**: licencja roczna plus wsparcie (F9+).

> ⚠️ **Warunek prawny**: odsprzedaż dostępu do płatnego API wymaga zgody dostawcy (umowy resellerskiej lub partnerskiej). Scraping stron wymaga analizy ToS i prawa (np. prawa sui generis do baz danych w UE). Żaden płatny konektor nie trafia do katalogu publicznego bez odhaczonego pola `legal.resale_approved` w manifeście.

## 6. Priorytety (w kolejności)

1. **Bezpieczeństwo i poprawność rozliczeń**: żadnego wycieku między tenantami, żadnego „zgubionego” lub podwójnie naliczonego centa.
2. **Szybkość**: narzut gateway p95 < 15 ms, `search` p95 < 50 ms.
3. **Oszczędność kontekstu**: minimum tokenów w każdej odpowiedzi do agenta.
4. **Szerokość katalogu**: dodanie nowego źródła w minutach, nie dniach.

## 7. Zakres MVP (F0–F5)

W MVP:

- gateway MCP z czterema meta-narzędziami,
- katalog z importem OpenAPI i manifestami `http-manifest`,
- 3–5 konektorów startowych, w tym co najmniej jeden płatny (np. CoinGecko Pro, Etherscan),
- czat w dsh z pluginem onemcp,
- konta, organizacje i klucze API,
- ledger, prepaid przez Stripe, faktury miesięczne i BYOK.

Poza MVP (później):

- agregacja zewnętrznych serwerów MCP i tryb handoff (F6),
- Connector Studio i adapter przeglądarkowy (F7),
- pełny dashboard (F8),
- SSO, on-prem i certyfikacje (F9).

## 8. Słownik

- **Provider**: dostawca danych (np. CoinGecko).
- **Connector**: wersjonowany manifest opisujący, jak rozmawiać z providerem.
- **Capability**: pojedyncza operacja, którą agent może wywołać (np. `coingecko.price.simple`). Odpowiednik jednego narzędzia MCP.
- **Card**: skrócona reprezentacja capability zwracana przez `onemcp_search`.
- **Proxy / handoff**: dwa tryby wykonania, opisane w ARCHITECTURE.md.
- **Credit / micro-unit**: jednostka rozliczeniowa. 1 USD = 1 000 000 micro-units.
