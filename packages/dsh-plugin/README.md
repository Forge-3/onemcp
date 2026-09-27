# @onemcp/dsh-plugin

Czat z dostępem do onemcp w [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Przypięta wersja dsh: **0.1.5-rc.3** (pole `dshVersion` i `peerDependencies`). Szczegóły i wnioski ze spike’u: [docs/dsh-plugin.md](../../docs/dsh-plugin.md).

```bash
pnpm --filter @onemcp/dsh-plugin install-profile     # kopiuje profil do ~/.dsh/profiles/onemcp i linkuje plugin
export ONEMCP_API_KEY=omcp_live_...                   # dashboard → Klucze API
export ONEMCP_URL=http://localhost:4000/mcp
export DEEPSEEK_API_KEY=...                           # model dla dsh
npx @deepseek-ai/dsh@0.1.5-rc.3 web --profile onemcp
```

Zawartość:

- `cordis.patch.yml` — bundle patch: wiersz `@deepseek-ai/dsh-mcp-client` (Streamable HTTP do gatewaya, klucz z ENV) i wiersz pluginu ze skillem,
- `lib/index.js` — plugin Cordis rejestrujący skill `onemcp` (`ctx.skills.register`),
- `skill/onemcp.md` — instrukcja dla modelu (search → describe → call, `fields`/`max_tokens`, `untrusted`, koszty),
- `profile/` — profil `onemcp`: sandbox read-only, bez shella i narzędzi plików.
