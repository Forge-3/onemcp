# ADR-0001: NestJS + Fastify, TypeScript w całym backendzie

- Status: zaakceptowana (2026-09-26)

## Kontekst

Potrzebujemy szybkiego backendu (ścieżka krytyczna gateway) i spójnego stosu z czatem opartym na DeepSeek Harness (Node/TS). Zespół Forge3 pracuje w NestJS (np. projekt KRS Intelligence). Rozważaliśmy Rust i Go dla gateway.

## Decyzja

Cały backend piszemy w TypeScript na NestJS 11 z adapterem `@nestjs/platform-fastify`. Gateway i API to osobne aplikacje w jednym monorepo pnpm.

## Konsekwencje

- (+) jeden język z pluginem dsh i SDK MCP (`@modelcontextprotocol/sdk`), wspólne typy i DTO, znane narzędzia zespołu
- (+) Fastify daje niski narzut HTTP
- (−) wyższe zużycie pamięci i gorsze p99 niż w Rust lub Go. Mitygacja: indeks w pamięci, brak synchronicznych zapytań do DB na ścieżce krytycznej, k6 w CI
- Jeśli SLO nie da się utrzymać, możemy wymienić samą ścieżkę `call` na moduł natywny lub osobny serwis bez zmiany kontraktu MCP
