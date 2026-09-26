# ADR-0006: czat jako cienki plugin do DeepSeek Harness

- Status: zaakceptowana (2026-09-26)

## Kontekst

Potrzebujemy czatu dla użytkowników końcowych. DeepSeek Harness (MIT, Node/TS, Cordis) daje Web UI, pętlę agenta, sesje i klienta MCP, a wszystko w nim jest pluginem. Jest jednak w developer preview.

## Decyzja

Czat to `@onemcp/dsh-plugin` i profil `onemcp` w dsh. Plugin tylko łączy się z gateway, dostarcza skill i panel UI. Wersja dsh jest przypięta i pokryta testem kontraktowym.

## Konsekwencje

- (+) gotowy czat bez budowy własnego UI i pętli agenta, zgodność z ekosystemem pluginów dsh
- (+) gateway pozostaje niezależny od klienta (Claude, Cursor, dsh)
- (−) ryzyko zmian API dsh. Mitygacja: cienka warstwa, pinning, test kontraktowy, spike w OMCP-006
