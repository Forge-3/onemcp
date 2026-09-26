# apps/gateway — data plane

Endpoint MCP (`/mcp`, Streamable HTTP) z czterema meta-narzędziami ([docs/meta-tools.md](../../docs/meta-tools.md)): wyszukiwanie w katalogu, wykonanie wywołań upstream, shaping odpowiedzi, rezerwacje budżetu i usage.

- Stos: NestJS 11 + Fastify, `@modelcontextprotocol/sdk`, undici, ajv, Redis.
- Bez endpointów administracyjnych i webhooków (ADR-0002).
- Scaffold: OMCP-004. Pierwsza funkcjonalność: F2 (OMCP-201…209).
