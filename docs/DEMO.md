# Scenariusz demo dla klienta (≈ 20 min)

Cel: pokazać, że agent dostaje **jeden** serwer MCP zamiast dziesiątek, znajduje źródła sam, a firma ma kontrolę nad kosztami, bezpieczeństwem i audytem.

## Przygotowanie (dzień wcześniej)

```bash
pnpm install && pnpm infra:up && pnpm demo      # albo: docker compose --profile app up -d --build
export ONEMCP_API_KEY=$(cat .data/demo-api-key)
pnpm demo:agent                                  # sanity check: cena ETH + ostatni blok z żywych API
```

- Opcjonalnie `ANTHROPIC_API_KEY` w `.env` → zakładka **Agent (demo)** (najmocniejszy punkt demo bez konfigurowania klienta).
- Opcjonalnie klucz Etherscan (darmowy) — do pokazania BYOK.
- Sprawdź dostęp do internetu z maszyny demo (źródła są na żywo: CoinGecko, NBP, EBC, Open-Meteo, GLEIF, KRS, publiczny węzeł Ethereum).
- Zaloguj się do dashboardu jako `demo@onemcp.dev` i w drugiej karcie jako `admin@onemcp.dev`.

## 1. Problem (2 min) — Playground

Dashboard → **Playground**. Pasek na górze: „kontekst agenta z onemcp ~560 tokenów vs ~3 400 tokenów” przy 43 narzędziach — i rośnie liniowo z każdym nowym źródłem, a u nas zostaje stały.

## 2. Agent sam znajduje źródła (5 min)

**Agent (demo)** (albo Claude Code/Claude Desktop z konfiguracją z „Podłącz agenta”):

1. „Jaka jest cena ETH w USD i ostatni blok Ethereum?” → rozwiń _Ślad narzędzi_: `onemcp_search` → `onemcp_call` (CoinGecko, węzeł Ethereum); `fields` ograniczają odpowiedź do kilkudziesięciu tokenów.
2. „Ile kosztuje 1 EUR w złotówkach wg NBP i wg EBC?” — pytanie po polsku, katalog po angielsku: wyszukiwarka ma słownik PL→EN.
3. „Sprawdź w rejestrze LEI firmę PKO Bank Polski” / „Dane spółki KRS 0000026438” — KYC dla banku.
4. Pokaż `meta.cost` i `cached` — drugie identyczne pytanie idzie z cache (tylko opłata platformowa).

## 3. Pieniądze pod kontrolą (4 min)

- **Saldo i płatności**: doładowanie (Stripe albo tryb demo), ledger — każde wywołanie to wpis podwójnego zapisu co do mikrodolara.
- **Polityki i limity**: ustaw limit dzienny `$0.001` → zapytaj agenta → `BUDGET_EXCEEDED`. Przywróć.
- **Zużycie**: wykres i tabela per capability (p50/p95, błędy, koszt).

## 4. Bezpieczeństwo i zgodność (4 min)

- **Polityki**: denylista `coingecko.*` → źródło znika z `onemcp_search` natychmiast (pub/sub, bez restartu).
- **Własne klucze (BYOK)**: dodaj klucz Etherscan → karta zmienia się z „byok (add your key)” na „byok”; klucz szyfrowany kopertowo, nigdy nie wraca do przeglądarki.
- **Klucze API**: unieważnij klucz → agent dostaje 401 w ciągu milisekund.
- **Audyt**: łańcuch hashy, eksport JSONL do SIEM; jako operator **Raporty operatora → Weryfikuj łańcuch audytu**.
- Odpowiedzi źródeł zawsze w kopercie `untrusted: true` (prompt injection), a egress przechodzi przez SSRF guard z allowlistą.

## 5. Nowe źródło w minutę (3 min) — Connector Studio (admin)

1. **Serwer MCP**: wklej URL publicznego serwera MCP (np. `https://mcp.deepwiki.com/mcp`, slug `deepwiki`) → wersja w review z **przypiętymi hashami** narzędzi.
2. Albo **OpenAPI** / **HAR** (nagranie z DevTools API bez dokumentacji).
3. „Wywołaj testowo” w sandboxie → zaznacz checklistę prawną → **Zatwierdź i opublikuj** → wróć do Playground i wyszukaj nowe źródło.
4. Opowiedz o rug-pull: jeśli dostawca MCP zmieni opis narzędzia, gateway blokuje je automatycznie i cofa wersję do review.

## Pytania, które padają

- _On-prem?_ Tak: `docker compose --profile app` dziś, Helm w F9; embeddingi działają offline.
- _Dane w UE?_ Region per org, hosting SaaS w UE (decyzja F9), BYOK + KMS klienta. Zob. [compliance.md](compliance.md).
- _Własne API wewnętrzne?_ Manifest/OpenAPI w Studio, allowlista hostów per konektor; dostęp przez polityki org.
- _Legalność odsprzedaży?_ Płatny konektor bez `legal.resale_approved` może działać tylko w trybie BYOK — wymusza to walidator.

## Gdy coś nie działa

| Objaw                         | Przyczyna / obejście                                                         |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `UPSTREAM_ERROR … 403/5xx`    | źródło niedostępne z sieci demo — wybierz inne (NBP/EBC są najstabilniejsze) |
| `RATE_LIMITED` przy CoinGecko | publiczny limit ~30/min — odczekaj `retry_after_s` albo pokaż cache          |
| Agent (demo) wyłączony        | brak `ANTHROPIC_API_KEY` w `.env` (restart `pnpm demo:start`)                |
| Pusty katalog                 | `pnpm demo:setup` (publikacja konektorów)                                    |
