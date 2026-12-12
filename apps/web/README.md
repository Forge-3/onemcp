# apps/web, dashboard (Vue 3 + Vite + Tailwind)

`pnpm --filter @onemcp/web dev` (port 3000). Na Cloudflare konsola działa pod `/app/` obok strony, zob. [apps/site](../site/README.md). Konfiguracja: lokalnie `VITE_API_URL` / `VITE_GATEWAY_URL` (domyślnie localhost); w kontenerze `web` w runtime przez `ONEMCP_API_URL`, `ONEMCP_GATEWAY_URL`, `ONEMCP_DEMO` (plik `/config.js`, OMCP-1103) oraz `ONEMCP_WEB_URL` (bezwzględne adresy w meta tagach podglądu linków, OMCP-1414). Logo, kolory, obraz OG i ikony: [docs/brand.md](../../docs/brand.md). Sesja w ciasteczku `httpOnly` na hoście API (OMCP-808). Decyzja o SPA zamiast Nuxt: [ADR-0009](../../docs/adr/0009-dashboard-vue-spa.md).

Widoki: Przegląd, Podłącz agenta (Claude Code/Desktop, Cursor, dsh), Agent (demo), Playground (search → describe → call przez gateway z tokenem sesji), Katalog, Zużycie, Saldo i płatności, Klucze API, BYOK, Polityki i limity, Audyt; dla operatora: Connector Studio i Raporty.
