# apps/site, strona onemcp.org

Statyczny landing page (Vite, czysty HTML i CSS, bez frameworka). Źródło wyglądu: canvas „onemcp — redesign” (Claude Design), tokeny jak w [docs/brand.md](../../docs/brand.md).

- `pnpm --filter @onemcp/site dev` (port 3001).
- Dwie wersje językowe: `index.html` (PL, `/`) i `en/index.html` (EN, `/en/`). Zmiana układu musi trafić do obu plików: `scripts/i18n.test.ts` porównuje ich strukturę (tagi, klasy, atrybuty `data-*`) i sprawdza kotwice oraz `hreflang`.
- Liczby konektorów i capabilities (`{{catalog.*}}` w `index.html`) są liczone z `connectors/*/manifest.yaml` przy buildzie (`scripts/catalog.ts`). Nieznany slug albo literówka w placeholderze przerywa build.
- Przy buildzie powstają też `robots.txt`, `sitemap.xml`, `llms.txt` (`scripts/seo.ts`) i wersje Markdown stron, `index.md` i `en/index.md` (`scripts/markdown.ts`). Worker zwraca Markdown pod tym samym adresem, gdy klient wyśle `Accept: text/markdown` (darmowy plan Cloudflare nie ma wbudowanej funkcji Markdown for Agents).
- Pliki marki (`favicon`, `og.png`, ikony) są brane z `apps/web/public`.

## Cloudflare

Jeden Worker `onemcp-web` (`wrangler.jsonc`, `worker/index.ts`) obsługuje `onemcp.org`:

- `/` to ta strona, `/app/` to konsola `apps/web` zbudowana z `WEB_BASE=/app/`;
- `/app/config.js` powstaje z vars `ONEMCP_API_URL`, `ONEMCP_GATEWAY_URL`, `ONEMCP_DEMO` (odpowiednik `infra/nginx/40-onemcp-config.sh`); nieznane ścieżki pod `/app/` dostają powłokę SPA;
- nagłówki bezpieczeństwa jak w `infra/nginx/web.conf.template`, `www.` przekierowuje na domenę główną.

Deploy: `pnpm --filter @onemcp/site deploy:cf` (buduje stronę i konsolę do `dist/`, potem `wrangler deploy`). Wymaga `wrangler login`.
