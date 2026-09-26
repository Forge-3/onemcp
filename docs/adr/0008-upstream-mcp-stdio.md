# ADR-0008: upstream MCP tylko przez Streamable HTTP; stdio poza MVP

- Status: zaakceptowana (2026-09-26) — rozstrzyga otwartą decyzję F6 z PLAN.md (OMCP-605)

## Kontekst

Wiele serwerów MCP działa tylko jako proces stdio (`npx some-server`). Uruchamianie cudzego kodu w procesie gatewaya jest sprzeczne z zasadą „żadnego kodu z manifestu” (AGENTS.md §3) i z modelem zagrożeń (ucieczka z procesu, dostęp do sekretów i sieci wewnętrznej).

## Decyzja

1. Adapter `mcp-upstream` obsługuje **wyłącznie Streamable HTTP**. Ruch idzie przez `SafeHttpClient` (`safeFetch`): allowlista hostów, blokada SSRF z pinningiem DNS, limity czasu i rozmiaru, bez długich strumieni SSE.
2. Definicje narzędzi są **pinowane** (`mcp.tool_hashes`, SHA-256 kanonicznego `{name, description, inputSchema}`); manifest bez hashy nie przechodzi walidacji. Zmiana definicji blokuje narzędzie w gatewayu natychmiast i przenosi wersję konektora do `review`.
3. Serwery stdio: dopiero po wdrożeniu izolowanego runnera (kontener na żądanie z `--network` ograniczonym do allowlisty, read-only FS, limity CPU/RAM, bez sekretów platformy), wystawiającego je jako Streamable HTTP. Gateway nigdy nie uruchamia procesów.

## Konsekwencje

- (+) brak wykonywania obcego kodu w data plane, jeden mechanizm egress dla wszystkich adapterów
- (−) serwery tylko-stdio wymagają osobnego hostingu (np. `mcp-proxy`/`supergateway` w kontenerze klienta) do czasu runnera
