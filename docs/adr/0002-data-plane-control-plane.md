# ADR-0002: rozdzielenie data plane (gateway) i control plane (api)

- Status: zaakceptowana (2026-09-26)

## Kontekst

Ruch agentów jest duży, wrażliwy na latencję i wystawiony na prompt injection. Operacje administracyjne i płatnicze są rzadkie, ale najbardziej wrażliwe.

## Decyzja

Dwa deployowalne procesy: `apps/gateway` (tylko MCP i wykonanie) oraz `apps/api` (identity, katalog, billing, webhooki, Studio). Łączy je Postgres, Redis (pub/sub, kolejki) i wspólne pakiety.

## Konsekwencje

- (+) niezależne skalowanie, mniejsza powierzchnia ataku gateway, ograniczony zasięg incydentu
- (+) gateway może działać z uprawnieniami DB ograniczonymi do odczytu katalogu i zapisu usage
- (−) dwie aplikacje do utrzymania, potrzeba spójnego unieważniania cache (pub/sub)
