# CLAUDE.md

@AGENTS.md

## Dodatkowo dla Claude Code

- Stan projektu i kolejne kroki: [PLAN.md](PLAN.md) (fazy) i [TASKS.md](TASKS.md) (zadania z DoD).
- Przed pracą nad Stripe załaduj skill `stripe:stripe-best-practices`.
- Do testowania gateway użyj MCP Inspector (`npx @modelcontextprotocol/inspector`) albo dodaj lokalny `.mcp.json` wskazujący na `http://localhost:4000/mcp`. Nie commituj go z kluczem.
- Infrastruktura lokalna: `pnpm infra:up` (Postgres + pgvector, Redis).
