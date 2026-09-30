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

## Pola dodane w implementacji v1 (zgodne wstecz)

| Pole                                                  | Znaczenie                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `provider.description`                                | opis dostawcy (katalog)                                                                    |
| `auth.optional: true`                                 | wywołuj bez klucza, gdy org/platforma go nie ma (np. publiczny tier z opcjonalnym kluczem) |
| `auth.prefix`                                         | prefiks wartości nagłówka (np. `Token `)                                                   |
| `pricing.platform_fee_micros`                         | nasza opłata za wywołanie (także BYOK i darmowe źródła); nie wymaga `resale_approved`      |
| `capabilities[].base_url`                             | inny host/ścieżka bazowa dla jednej capability (host musi być w `egress.allow_hosts`)      |
| `capabilities[].pagination`                           | `{ style: page \| offset \| cursor, param, start, page_size?, next_cursor_path? }`         |
| `capabilities[].examples`                             | przykładowe argumenty (playground, `describe`)                                             |
| `capabilities[].handoff`                              | `allowed \| forbidden` (domyślnie `forbidden`)                                             |
| `capabilities[].tool` + `mcp.url` + `mcp.tool_hashes` | adapter `mcp-upstream`; **każde** narzędzie musi mieć przypięty hash (`import-mcp`)        |
| `provider.contact`, `provider.support_url`            | kontakt do właściciela API (e-mail lub URL) i strona wsparcia; informacyjne                |
| `version`                                             | wersja opisu API zadeklarowana przez właściciela (semver, np. `1.2.0`); informacyjna       |
| `source_url`                                          | skąd wygenerowano manifest (np. URL dokumentu OpenAPI); pochodzenie, nie jest pobierane    |
| `pricing.seller_per_call_micros`                      | cena dewelopera za wywołanie; tylko dla konektorów z właścicielem (zob. niżej)             |

Szablony: wartość będąca w całości `{{args.x}}` wstawiana jest jako surowa wartość JSON (w `body`) albo pomijana, gdy argumentu brak (query, nagłówki). Wartości domyślne z `input_schema.default` uzupełnia walidator. Uwaga: JSONB nie zachowuje kolejności kluczy `query`.

## Pola: zasady

- `id` capability: `<provider.slug>.<group>.<action>`, snake_case, unikalne globalnie.
- `summary`: jedno zdanie, najwyżej 160 znaków, po angielsku (lepsza jakość embeddingów). Trafia do karty w `search`.
- Szablony `{{args.x}}` służą **wyłącznie do podstawiania**: bez wyrażeń, bez logiki. Wartości są kodowane zależnie od miejsca (path, query, header, body).
- `egress.allow_hosts` jest wymagane i sprawdzane także po redirectach.
- `auth.credential` wskazuje na `Credential`. Sekretów nigdy nie ma w manifeście.
- `legal.resale_approved: false` przy płatnym `pricing`: konektor da się opublikować tylko jako `byok: required`.

## Konektory deweloperów (OMCP-1201)

Konektor może mieć **właściciela** (organizację). Własność i widoczność są w bazie (`Connector.ownerOrgId`, `Connector.visibility`), a **nie** w manifeście: deweloper nie może w manifeście ogłosić się właścicielem ani ustawić własnego udziału platformy.

| Zasada                                                                                                                     | Egzekwowane w                                     |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| slug konektora dewelopera zaczyna się od `x_` (`DEVELOPER_SLUG_PREFIX`); konektory platformy nie mogą używać tego prefiksu | `ownershipIssues` (publikacja)                    |
| slug jest przypisany do pierwszego właściciela; publikacja pod cudzym slugiem jest odrzucana (bez ujawniania właściciela)  | `publishManifest` (transakcja)                    |
| deweloper nie ustawia `upstream_per_call_micros` (to nasz koszt) ani nie zatwierdza własnej wersji                         | `ownershipIssues`                                 |
| `seller_per_call_micros` wolno ustawić tylko przy właścicielu i nie razem z `upstream_per_call_micros`                     | `ownershipIssues`, schemat manifestu              |
| `provider.trust_tier` jest ignorowany: konektory dewelopera są zawsze `community`                                          | `publishManifest`                                 |
| nowy konektor dewelopera jest `private` (widoczny i wywoływalny tylko przez własną org), `public` po review platformy      | `Connector.visibility` + RLS `catalog_visibility` |
| udział platformy w cenie dewelopera to `Connector.revenueShareBps` (brak = domyślny), ustawia go platforma                 | baza (0–10000, `CHECK`)                           |

RLS: `Connector` jest widoczny publicznie albo dla właściciela, a `ConnectorVersion` i `Capability` dziedziczą widoczność przez podzapytanie, więc prywatnego manifestu nie da się odczytać „bocznymi drzwiami”. Zapisy do katalogu wymagają kontekstu właściciela albo `withSystem` (płaszczyzna sterowania). Wyliczanie ceny z `seller_per_call_micros` i podział przychodu w ledgerze to OMCP-1203.

## Adaptery

| adapter         | Źródło capabilities                                                               | Faza  |
| --------------- | --------------------------------------------------------------------------------- | ----- |
| `openapi`       | generowane z OpenAPI 3.x (`openapi_url` / plik), potem ręczne poprawki opisów     | F1–F2 |
| `http-manifest` | ręcznie lub przez Studio (np. z HAR)                                              | F1–F2 |
| `mcp-upstream`  | `tools/list` zewnętrznego serwera MCP, z hashami definicji (`tool_hashes`)        | F6    |
| `browser`       | kroki Playwright w ograniczonym DSL (goto, fill, click, extract) bez dowolnego JS | F7    |

## Walidacja i publikacja

```bash
pnpm connector:validate                          # wszystkie konektory
pnpm --filter @onemcp/connector-sdk cli publish ../../connectors/nbp            # → status review
pnpm connector:publish                           # dev/demo: publikacja wszystkich z --approve
pnpm --filter @onemcp/connector-sdk cli import-openapi spec.json --provider acme --out ../../connectors/acme
pnpm --filter @onemcp/connector-sdk cli import-har rec.har --provider acme --out ../../connectors/acme
pnpm --filter @onemcp/connector-sdk cli import-mcp https://mcp.example.com/mcp --provider acme_mcp --out ../../connectors/acme_mcp
pnpm connector:readme                            # README konektorów generowane z manifestów
```

JSON Schema manifestu dla edytorów: `packages/connector-sdk/schema/connector-manifest.schema.json` (w manifestach: `# yaml-language-server: $schema=…`). W produkcji wersje w `review` zatwierdza operator w Connector Studio (checklista prawna).
