# Specyfikacja manifestu konektora (v1)

Konektor to katalog `connectors/<provider>/` z plikiem `manifest.yaml` i `README.md`. Manifest jest **deklaratywny**: nie zawiera kodu. Walidacja odbywa się przez schemat zod w `packages/connector-sdk` (źródło prawdy), a ten dokument go opisuje.

Opublikowana wersja jest niemutowalna. Zmiana manifestu oznacza nową `ConnectorVersion` z nowym `manifestHash` (SHA-256 kanonicznego JSON).

## Przykład

```yaml
schema: onemcp/connector@1
provider:
  slug: coingecko
  name: CoinGecko
  homepage: https://www.coingecko.com
  trust_tier: verified # verified | community | experimental

adapter: http-manifest # openapi | http-manifest | mcp-upstream | browser

base_url: https://pro-api.coingecko.com/api/v3
egress:
  allow_hosts: [pro-api.coingecko.com] # wymagane; żaden inny host nie jest osiągalny

auth:
  type: header # none | header | query | bearer | basic | oauth2_client_credentials
  name: x-cg-pro-api-key
  credential: coingecko # nazwa credentialu (platform lub BYOK)
  byok: allowed # allowed | required | forbidden

defaults:
  timeout_ms: 5000
  cache_ttl_s: 15
  rate_limit: { rps: 20 } # limit po naszej stronie, poniżej limitu dostawcy

pricing:
  currency: USD
  upstream_per_call_micros: 150 # nasz koszt u dostawcy
  markup_bps: 3000 # +30%
  # per_unit: { field: "$.items.length", micros: 10 }   # opcjonalnie: opłata od liczby elementów

legal:
  resale_approved: false # MUSI być true, aby opublikować płatny konektor publicznie
  tos_url: https://www.coingecko.com/en/api_terms
  notes: 'Czekamy na umowę partnerską.'

capabilities:
  - id: coingecko.price.simple
    title: Simple price
    summary: Current price of one or more coins in given fiat/crypto currencies.
    tags: [crypto, price, market]
    request:
      method: GET
      path: /simple/price
      query:
        ids: '{{args.ids}}'
        vs_currencies: '{{args.vs_currencies}}'
    input_schema:
      type: object
      required: [ids, vs_currencies]
      properties:
        ids:
          {
            type: string,
            description: "Comma-separated CoinGecko coin ids, e.g. 'bitcoin,ethereum'",
          }
        vs_currencies: { type: string, description: "Comma-separated, e.g. 'usd,pln'" }
    response:
      select: '$' # JSONPath-lite, co zwracamy jako `data`
      output_hint: '{ <coin>: { <currency>: number } }'
    cache_ttl_s: 10
```

## Pola: zasady

- `id` capability: `<provider.slug>.<group>.<action>`, snake_case, unikalne globalnie.
- `summary`: jedno zdanie, najwyżej 160 znaków, po angielsku (lepsza jakość embeddingów). Trafia do karty w `search`.
- Szablony `{{args.x}}` służą **wyłącznie do podstawiania**: bez wyrażeń, bez logiki. Wartości są kodowane zależnie od miejsca (path, query, header, body).
- `egress.allow_hosts` jest wymagane i sprawdzane także po redirectach.
- `auth.credential` wskazuje na `Credential`. Sekretów nigdy nie ma w manifeście.
- `legal.resale_approved: false` przy płatnym `pricing`: konektor da się opublikować tylko jako `byok: required`.

## Adaptery

| adapter         | Źródło capabilities                                                               | Faza  |
| --------------- | --------------------------------------------------------------------------------- | ----- |
| `openapi`       | generowane z OpenAPI 3.x (`openapi_url` / plik), potem ręczne poprawki opisów     | F1–F2 |
| `http-manifest` | ręcznie lub przez Studio (np. z HAR)                                              | F1–F2 |
| `mcp-upstream`  | `tools/list` zewnętrznego serwera MCP, z hashami definicji (`tool_hashes`)        | F6    |
| `browser`       | kroki Playwright w ograniczonym DSL (goto, fill, click, extract) bez dowolnego JS | F7    |

## Walidacja i publikacja

```bash
pnpm connector:validate connectors/coingecko
pnpm connector:publish  connectors/coingecko   # status → review; publikacja wymaga zatwierdzenia
```
