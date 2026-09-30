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
- (−) Redis Cluster wymaga, by klucze skryptu były w jednym slocie, klucze org mają hash tag `{orgId}`, ale globalny indeks wygasania i strumienie nie; w MVP pojedynczy Redis

## Uzupełnienie (2026-09-30): utrata danych Redis (OMCP-1004)

Zachowanie zostało sprawdzone testem na prawdziwym stosie (`apps/api/test/redis-loss.e2e.test.ts`, `FLUSHDB` w trakcie działania gateway):

- **Wywołania nie stają.** Gdy brakuje klucza salda, skrypt `reserve` zwraca `NOINIT`, gateway inicjuje lustro z ledgera i ponawia próbę. Nie trzeba restartować procesów.
- **Wywołanie w locie jest rozliczone dokładnie raz.** Rezerwacja sprzed utraty i capture po niej kończą się jednym wpisem w ledgerze (ścieżka `LATE`).
- **Rozbieżność lustra jest naprawiana.** Jeśli lustro zostało odbudowane z ledgera, zanim worker zaksięgował capture wysłany tuż po utracie, lustro jest za wysokie o kwotę tego capture. Rekoncyliacja (co minutę, tylko przy opróżnionym outboxie) robi teraz: (1) pierwsze wykrycie tylko zapisuje sygnaturę `redis:ledger` i alarmuje, (2) **ta sama** rozbieżność w kolejnym przebiegu jest naprawiana w stronę ledgera atomowym compare-and-set (`LUA_REPAIR_WALLET`: zapis tylko, jeśli saldo nadal ma zaobserwowaną wartość), z wpisem audytu `billing.mirror_repaired` i alertem. Rozbieżność, która zmienia wartość między przebiegami, jest traktowana jak ruch na żywo i nie jest ruszana. Naprawa działa w obie strony (zbyt niskie lustro blokowałoby klienta).

**Czego to NIE odtwarza (znane ograniczenia):**

1. **Niezaksięgowane zdarzenia w strumieniu przepadają razem z Redisem.** Capture i usage, których worker jeszcze nie zapisał, są stracone; klient nie zostaje obciążony za te wywołania. Okno to (RPO) to około 1 s przy `appendfsync everysec` po awarii procesu Redis, a przy utracie całego dysku bez repliki wszystko od ostatniego zapisu na dysk.
2. **Liczniki limitów wydatków (`omcp:spend:*`) zerują się.** Po utracie limity dzienne i miesięczne (org i klucza) liczą od zera do końca okresu. Odtwarzanie ich z ledgera i `UsageEvent` to osobne zadanie.
3. **Rezerwacje w locie są tracone** (nie blokują już salda), ale ich capture i tak się rozlicza.

Wysoka dostępność (replika Redis + Sentinel albo zarządzany Redis z replikacją) pozostaje decyzją infrastrukturalną i jest wymagana przed umową z SLA.
