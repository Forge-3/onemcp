# ADR-0004: konektory deklaratywne (manifest), bez kodu per provider

- Status: zaakceptowana (2026-09-26)

## Kontekst

Klienci regulowani (banki) wymagają audytowalności. Chcemy dodawać źródła szybko, także z pomocą AI, bez ryzyka wykonania złośliwego kodu.

## Decyzja

Każdy konektor to wersjonowany manifest YAML walidowany schematem zod (docs/connector-manifest.md). Adaptery (openapi, http-manifest, mcp-upstream, browser) są generyczne. AI w Connector Studio generuje wyłącznie manifest, a publikację zatwierdza człowiek.

## Konsekwencje

- (+) audyt przez diff manifestów, niemutowalne wersje z `manifestHash`
- (+) brak arbitralnego kodu w runtime
- (−) źródła o nietypowym protokole wymagają rozszerzenia schematu i adaptera
