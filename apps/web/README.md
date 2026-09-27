# apps/web — dashboard (Vue 3 + Vite + Tailwind)

`pnpm --filter @onemcp/web dev` (port 3000). Konfiguracja przy buildzie: `VITE_API_URL`, `VITE_GATEWAY_URL`. Decyzja o SPA zamiast Nuxt: [ADR-0009](../../docs/adr/0009-dashboard-vue-spa.md).

Widoki: Przegląd, Podłącz agenta (Claude Code/Desktop, Cursor, dsh), Agent (demo), Playground (search → describe → call przez gateway z tokenem sesji), Katalog, Zużycie, Saldo i płatności, Klucze API, BYOK, Polityki i limity, Audyt; dla operatora: Connector Studio i Raporty.
