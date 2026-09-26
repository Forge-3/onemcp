# connectors/

Jeden katalog = jeden provider: `manifest.yaml` + `README.md` (generowany: `pnpm connector:readme`). Specyfikacja: [docs/connector-manifest.md](../docs/connector-manifest.md). Manifesty nie zawierają sekretów ani kodu.

| Katalog         | Provider                 | Klucz                  | Capabilities |
| --------------- | ------------------------ | ---------------------- | ------------ |
| `coingecko`     | CoinGecko (public API)   | nie (opcjonalnie Demo) | 6            |
| `coingecko_pro` | CoinGecko Pro            | BYOK (wymagany)        | 2            |
| `etherscan`     | Etherscan V2             | BYOK (wymagany)        | 5            |
| `ethereum_rpc`  | Ethereum JSON-RPC        | nie                    | 5            |
| `nbp`           | Narodowy Bank Polski     | nie                    | 5            |
| `frankfurter`   | Kursy referencyjne EBC   | nie                    | 4            |
| `open_meteo`    | Open-Meteo (pogoda, geo) | nie                    | 4            |
| `gleif`         | GLEIF (rejestr LEI)      | nie                    | 3            |
| `krs`           | KRS (rejestr firm PL)    | nie                    | 2            |
| `wikipedia`     | Wikipedia (EN, PL)       | nie                    | 3            |
| `defillama`     | DefiLlama (DeFi, TVL)    | nie                    | 4            |

Polecenia (z roota repo):

```bash
pnpm connector:validate          # walidacja wszystkich manifestów
pnpm connector:publish           # publikacja (dev: z --approve) + embeddingi + catalog:changed
pnpm connector:readme            # regeneracja README z manifestów
pnpm --filter @onemcp/connector-sdk cli import-openapi spec.json --provider acme --out connectors/acme
pnpm --filter @onemcp/connector-sdk cli import-har rec.har --provider acme --out connectors/acme
```
