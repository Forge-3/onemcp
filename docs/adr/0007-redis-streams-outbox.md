# ADR-0007: outbox rozliczeń i zdarzeń w Redis Streams (zamiast BullMQ) w MVP

- Status: zaakceptowana (2026-09-26)

## Kontekst

ARCHITECTURE.md zakładał BullMQ dla usage/audytu i „outbox do Postgresa” dla rezerwacji. Gateway ma nie dotykać Postgresa na ścieżce krytycznej, a capture musi być atomowy z aktualizacją salda w Redis.

## Decyzja

1. Skrypty Lua (`reserve`, `capture`, `release`, `credit`) w **tym samym wywołaniu** aktualizują lustro salda w Redis i robią `XADD` do strumienia `omcp:stream:billing`. Nie ma stanu, w którym saldo w Redis zmieniło się bez zdarzenia do ledgera.
2. Worker w `apps/api` czyta strumień grupą konsumentów (`XREADGROUP`), księguje w ledgerze idempotentnie po `txKey` i robi `XACK` dopiero po commicie. Wiadomości zawieszone przejmuje `XAUTOCLAIM`, a „trujące” (>5 prób) trafiają do `<stream>:dead`.
3. Usage, audyt, `key_used` i sygnały kontrolne (`mcp_tool_changed`) idą strumieniem `omcp:stream:events`.
4. Redis działa z `appendonly yes`, `appendfsync everysec`, `maxmemory-policy noeviction`.

## Konsekwencje

- (+) jedna zależność mniej (BullMQ), atomowość salda i outboxa, at-least-once + idempotencja = exactly-once w ledgerze (test chaosu w `apps/api/test/acceptance.e2e.test.ts`)
- (−) utrata danych Redis (bez AOF) gubi niezaksięgowane capture. Mitygacja: AOF, rekoncyliacja co minutę (alert), w prod Redis z replikacją
- (−) Redis Cluster wymaga, by klucze skryptu były w jednym slocie — klucze org mają hash tag `{orgId}`, ale globalny indeks wygasania i strumienie nie; w MVP pojedynczy Redis
