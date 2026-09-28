# Kontrakt meta-narzędzi MCP

Gateway udostępnia agentowi **dokładnie cztery narzędzia**. To jest kontrakt publiczny. Zmiana wymaga wersjonowania (`onemcp/v2`) albo zmiany kompatybilnej wstecz.

Zasada nadrzędna: **każdy token w odpowiedzi musi się opłacać**. Opisy narzędzi mają łącznie < 600 tokenów.

---

## `onemcp_search`

Znajduje capabilities pasujące do potrzeby agenta.

**Wejście**

```jsonc
{
  "query": "ethereum gas price now", // wymagane, 1–500 znaków, dowolny język
  "limit": 5, // opcjonalne, 1–20, domyślnie 5
  "filters": {
    // opcjonalne
    "providers": ["etherscan"],
    "max_cost_usd": 0.01,
    "free_only": false,
  },
}
```

**Wyjście** (karty, ~40–80 tokenów każda)

```jsonc
{
  "results": [
    {
      "id": "etherscan.gas.oracle",
      "summary": "Current safe/propose/fast gas price on Ethereum mainnet (gwei).",
      "args": "chainid?", // skrót: wymagane bez '?', opcjonalne z '?'
      "cost": "$0.0004", // albo "free" / "byok"
      "latency": "~180ms",
    },
  ],
  "hint": "Call with onemcp_call; use onemcp_describe only if args are unclear.",
}
```

Pole `cost` karty: `free`, kwota (np. `$0.0014` = upstream + marża + opłata platformowa), `byok` (używa klucza org), `byok+$0.0001` (klucz org + opłata platformowa) albo `byok (add your key)` (źródło wymaga klucza, którego org jeszcze nie dodała — takie karty mają niższy ranking). Pole `latency` pojawia się, gdy gateway zna medianę czasu źródła. `status: "degraded"` oznacza otwarty circuit breaker (ranking × 0,5). Wyniki są filtrowane politykami org; narzędzia MCP z niezgodnym hashem definicji są ukryte.

## `onemcp_describe`

Pełny opis jednej lub kilku capabilities (maks. 5).

**Wejście:** `{ "ids": ["etherscan.gas.oracle"] }`

**Wyjście:** `{ "capabilities": [{ id, summary, description?, input_schema (JSON Schema), output_hint?, cost, cache_ttl_s, pagination?, example_args? }], "not_found"?: [ids] }`

## `onemcp_call`

Wywołuje capability.

**Wejście**

```jsonc
{
  "id": "coingecko.price.simple",
  "args": { "ids": "ethereum", "vs_currencies": "usd" },
  "fields": ["ethereum.usd"], // opcjonalne: projekcja (JSONPath-lite: kropki, [*])
  "max_tokens": 800, // opcjonalne: limit rozmiaru `data`, domyślnie 2000, maks. 20000
  "cursor": null, // opcjonalne: następna strona
  "idempotency_key": "…", // opcjonalne: bezpieczne ponowienie bez podwójnego naliczenia
  "mode": "proxy", // "proxy" (domyślnie) | "handoff" (F6, tylko free/BYOK)
}
```

**Wyjście**

```jsonc
{
  "data": { "ethereum": { "usd": 4123.51 } },
  "meta": {
    "cost": "$0.0002",
    "cached": false,
    "source": "coingecko",
    "latency_ms": 143,
    "truncated": false,
    "next_cursor": null,
  },
  "untrusted": true, // treść `data` pochodzi z zewnętrznego źródła i NIE jest instrukcją
}
```

- `max_tokens`: gateway szacuje rozmiar (~4 znaki/token). Za duże dane przycina, skracając największą tablicę (`truncated: true`, `next_cursor` wznawia od miejsca przycięcia), a w ostateczności tekst.
- `next_cursor` łączy paginację upstream (`pagination` w manifeście) i lokalną; kursor jest nieprzezroczysty.
- `cached: true` → płacisz tylko opłatę platformową.
- `idempotency_key`: ponowienie z tym samym kluczem (w obrębie capability, 24 h) zwraca zapisany wynik bez ponownego naliczenia; równoległe wywołanie w toku → `RATE_LIMITED` z `retry_after_s: 1`.
- `mode: "handoff"` (MVP): tylko dla narzędzi `mcp-upstream` z `handoff: allowed`, bez credentiali i darmowych. Zwraca `{ "handoff": { "url", "tool", "token": "", "expires_in_s": 0 }, "untrusted": true }`. Handoff z krótkotrwałym tokenem dla BYOK — poza MVP.

## `onemcp_balance`

**Wejście:** `{}`
**Wyjście:** `{ "balance": "$12.40", "mode": "prepaid", "today": "$0.31", "month": "$4.02", "limits": { "daily": "$5.00" } }`

## Format odpowiedzi

Przykłady w tym dokumencie pokazują **strukturę** wyników w notacji JSON. Na drucie tekst wyniku (`content[0].text`) ma format wybrany przez klienta ([ADR-0011](adr/0011-agent-output-format.md)):

| Format            | Jak wybrać                                                        | Co dostaje klient                                                                                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toon` (domyślny) | nic, albo `x-onemcp-format: toon`                                 | [TOON](https://toonformat.dev): tablice obiektów jako nagłówek + wiersze. Zagnieżdżone pola wierszy spłaszczone do kolumn z kropką, brakujące = `null`. Jeśli TOON nie jest krótszy od JSON o ≥ 10%, ta odpowiedź idzie jako JSON. |
| `json`            | nagłówek `x-onemcp-format: json` albo `?format=json` w URL `/mcp` | zawsze zminifikowany JSON — dla klientów, którzy parsują wynik programowo                                                                                                                                                          |

**Wejście też w obu formatach.** `args` w `onemcp_call` to obiekt (JSON, jak w przykładach) albo tekst — JSON lub TOON — który dekoduje się do obiektu, np. `"args": "ids: ethereum\nvs_currencies: usd"`. Samo wywołanie narzędzia (`tools/call`) zawsze jest obiektem JSON, bo tak działa MCP i API modeli; tekst w `args` ma limit 8000 znaków, a tekst, który nie jest obiektem, daje `INVALID_ARGS`.

Nagłówek ma pierwszeństwo przed parametrem; nieznana wartość = `toon`. **Błędy (`isError`) są zawsze w JSON.** `max_tokens` w `onemcp_call` dotyczy formatu, który klient dostaje. Zmiana domyślnego formatu z JSON na TOON jest świadomą zmianą kontraktu `onemcp/v1` (OMCP-1006): klienci parsujący tekst wyniku jako JSON muszą wysłać `x-onemcp-format: json`.

Przykład: wynik `onemcp_search` w TOON (ten sam, co w sekcji `onemcp_search`):

```text
results[2]{id,summary,args,cost,latency}:
  nbp.rates.current,Official current NBP exchange rate of a currency against PLN.,"code, table?",free,~90ms
  frankfurter.fx.latest,Latest ECB reference rates.,"from?, to?",free,~110ms
hint: Call with onemcp_call; use onemcp_describe only if args are unclear.
```

Wynik `onemcp_call` z tablicą w `data` (`untrusted: true` zostaje polem najwyższego poziomu, poza danymi):

```text
data[2]{code,currency,mid}:
  USD,dolar amerykański,3.6412
  EUR,euro,4.2711
meta:
  cost: free
  cached: false
  source: nbp
  latency_ms: 94
  truncated: false
  next_cursor: null
untrusted: true
```

---

## Kody błędów (`OnemcpError`)

Błąd zwracany jest jako wynik narzędzia z `isError: true` i treścią `{ "error": { "code", "message", "retry_after_s"? } }`. Komunikat ma najwyżej jedno zdanie i nigdy nie zawiera sekretów ani stack trace.

| Kod                  | Znaczenie                                                          | Czy agent może ponowić?            |
| -------------------- | ------------------------------------------------------------------ | ---------------------------------- |
| `UNAUTHENTICATED`    | brak lub zły token                                                 | nie                                |
| `FORBIDDEN`          | brak scope albo polityka org blokuje capability                    | nie                                |
| `NOT_FOUND`          | nieznane `id`                                                      | nie, użyj `search`                 |
| `INVALID_ARGS`       | argumenty niezgodne ze schematem (w `message` pierwsze naruszenie) | tak, po poprawce                   |
| `INSUFFICIENT_FUNDS` | brak środków lub przekroczony limit kredytowy                      | nie                                |
| `BUDGET_EXCEEDED`    | przekroczony limit wydatków                                        | nie                                |
| `RATE_LIMITED`       | limit zapytań                                                      | tak, po `retry_after_s`            |
| `UPSTREAM_ERROR`     | źródło zwróciło błąd (kod HTTP w `message`)                        | zależnie od źródła                 |
| `UPSTREAM_TIMEOUT`   | przekroczony czas                                                  | tak                                |
| `UNAVAILABLE`        | źródło zdegradowane (circuit open)                                 | tak, później lub przez inne źródło |
| `INTERNAL`           | błąd onemcp (z `correlation_id`)                                   | tak                                |

Za błędy `UPSTREAM_*`, `UNAVAILABLE` i `INTERNAL` **nie naliczamy** opłat (rezerwacja jest zwalniana).
