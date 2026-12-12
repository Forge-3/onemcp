# connectors/

Jeden katalog = jeden provider: `manifest.yaml` + `README.md` (generowany: `pnpm connector:readme`). Specyfikacja: [docs/connector-manifest.md](../docs/connector-manifest.md). Manifesty nie zawierają sekretów ani kodu.

| Katalog             | Provider                         | Klucz                  | Capabilities |
| ------------------- | -------------------------------- | ---------------------- | ------------ |
| `coingecko`         | CoinGecko (public API)           | nie (opcjonalnie Demo) | 6            |
| `coingecko_pro`     | CoinGecko Pro                    | BYOK (wymagany)        | 2            |
| `etherscan`         | Etherscan V2                     | BYOK (wymagany)        | 5            |
| `ethereum_rpc`      | Ethereum JSON-RPC                | nie                    | 5            |
| `nbp`               | Narodowy Bank Polski             | nie                    | 5            |
| `frankfurter`       | Kursy referencyjne EBC           | nie                    | 4            |
| `open_meteo`        | Open-Meteo (pogoda, geo)         | nie                    | 4            |
| `gleif`             | GLEIF (rejestr LEI)              | nie                    | 3            |
| `krs`               | KRS (rejestr firm PL)            | nie                    | 2            |
| `wikipedia`         | Wikipedia (EN, PL)               | nie                    | 3            |
| `defillama`         | DefiLlama (DeFi, TVL)            | nie                    | 4            |
| `binance`           | Binance (dane rynkowe)           | nie                    | 4            |
| `coinbase_exchange` | Coinbase Exchange (dane rynkowe) | nie                    | 3            |
| `kraken`            | Kraken (dane rynkowe)            | nie                    | 2            |
| `coinpaprika`       | CoinPaprika                      | nie                    | 3            |
| `geckoterminal`     | GeckoTerminal (DEX)              | nie                    | 3            |
| `dexscreener`       | DEX Screener                     | nie                    | 2            |
| `mempool_space`     | mempool.space (Bitcoin)          | nie                    | 4            |
| `solana_rpc`        | Solana JSON-RPC (publiczny)      | nie                    | 2            |
| `jupiter`           | Jupiter (ceny tokenów Solana)    | nie                    | 1            |
| `fear_greed`        | Crypto Fear & Greed Index        | nie                    | 1            |
| `world_bank`        | World Bank (makro)               | nie                    | 2            |
| `us_treasury`       | US Treasury FiscalData           | nie                    | 2            |
| `ecb_data`          | EBC Data Portal (SDMX)           | nie                    | 1            |
| `vies`              | VIES (walidacja VAT UE)          | nie                    | 1            |
| `openfigi`          | OpenFIGI (identyfikatory)        | nie                    | 1            |
| `nhtsa`             | NHTSA (VIN, akcje serwisowe)     | nie                    | 5            |
| `mf_vat`            | Biała lista podatników VAT (MF)  | nie                    | 2            |

Polecenia (z roota repo):

```bash
pnpm connector:validate          # walidacja wszystkich manifestów
pnpm connector:publish           # publikacja (dev: z --approve) + embeddingi + catalog:changed
pnpm connector:readme            # regeneracja README z manifestów
pnpm --filter @onemcp/connector-sdk cli import-openapi spec.json --provider acme --out connectors/acme
pnpm --filter @onemcp/connector-sdk cli import-har rec.har --provider acme --out connectors/acme
```
