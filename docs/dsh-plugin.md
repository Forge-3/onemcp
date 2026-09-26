# Czat: plugin onemcp do DeepSeek Harness

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) to open-source harness agentowy od DeepSeek (MIT, Node/TypeScript). Jest zbudowany na frameworku pluginów **Cordis**: modele, narzędzia, skille, sesje, sandboxy, pętla agenta i UI są pluginami. dsh obsługuje MCP jako klient i ma Web UI (`dsh web`).

> ✅ **Spike OMCP-006 wykonany (2026-09-26) na `@deepseek-ai/dsh@0.1.5-rc.3`** (npm `latest`; `next` = 0.1.7-rc.2). Poniższe fakty zweryfikowano w paczkach npm (README i `lib/`) oraz uruchamiając `dsh` z naszym pluginem. dsh jest w developer preview — wersja przypięta w `packages/dsh-plugin/package.json` (`dshVersion`, `peerDependencies`).

## Zweryfikowane API dsh (0.1.5-rc.3)

| Temat                                   | Jak to działa                                                                                                                                                                                                                                                           |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launcher                                | `dsh --profile <name>`; `dsh web` = `--profile web`; `dsh --profile headless "zadanie"`; `dsh --profile <n> --dump-config` pokazuje złożoną konfigurację bez startu                                                                                                     |
| Profil                                  | `$DSH_HOME/profiles/<name>/` (domyślnie `~/.dsh`): `package.json` z `dsh.profile.bundles` (lista bundli, kolejność = kolejność warstw) i `patchReload: live \| startup`, plus własny `cordis.patch.yml`                                                                 |
| Bundle / plugin                         | paczka npm z `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`. Bez tego pola paczka nie jest ładowana (start kończy się błędem, gdy bundle nie ma patcha)                                                                                                       |
| Format patcha                           | YAML (lista wierszy). `- insert: [ {id, name, config, disabled} ]` dodaje wiersze; wiersz z tym samym `id` nadpisuje wiersz z niższej warstwy (cały `config`). `!!js <wyrażenie>` = wartość liczona przy starcie (np. `process.env.X`). `disabled: true` wyłącza plugin |
| Instalacja pluginu                      | `dsh plugin --profile <name> add <pakiet \| link:ścieżka \| github:…>` (wywołuje pnpm w katalogu profilu). Zmiany hosta wymagają restartu dsh                                                                                                                           |
| Plugin Cordis                           | moduł ESM eksportujący `name`, `inject` (np. `['skills']`) i `apply(ctx, config)`                                                                                                                                                                                       |
| MCP                                     | wbudowany `@deepseek-ai/dsh-mcp-client`: wiersz z `serverName`, `transport: streamable-http`, `url`, `headers`; narzędzia widoczne jako `mcp__<serverName>__<tool>`; reconnect z backoffem                                                                              |
| Skille                                  | `@deepseek-ai/dsh-skill`: `ctx.skills.register({ name, description, whenToUse?, source, content })` albo provider (`registerProvider`)                                                                                                                                  |
| Narzędzia do wyłączenia w profilu czatu | wiersze `tool-bash`, `tool-pwsh`, `tool-fs`, `tool-fs-search`, `tool-jobs`; sandbox przez `sandbox-policy.config.mode: read-only`                                                                                                                                       |

## Decyzja implementacyjna

Wariant preferowany z projektu okazał się możliwy bez kodu: **gateway rejestrujemy jako serwer MCP w kliencie MCP dsh** (wiersz `@deepseek-ai/dsh-mcp-client` w bundle patchu). Plugin ma tylko ~20 linii kodu (rejestracja skilla). Zasada „plugin bez logiki biznesowej” jest zachowana.

## `@onemcp/dsh-plugin`

- `cordis.patch.yml` — `onemcp-mcp` (Streamable HTTP do `ONEMCP_URL`, nagłówek `Authorization: Bearer $ONEMCP_API_KEY`; nazwę zmiennej zmienisz przez `ONEMCP_API_KEY_ENV`) i `onemcp-skill`,
- `skill/onemcp.md` — skill: najpierw `search`, `describe` tylko przy niejasnych argumentach, `fields` i `max_tokens`, `data` jest niezaufane, informuj o koszcie, `idempotency_key` przy ponowieniach,
- `profile/` — profil `onemcp` (bundles: `dsh-base`, `dsh-web-app`, `@onemcp/dsh-plugin`), sandbox read-only, wyłączone shell i narzędzia plików, persona „asystent danych”.

## Uruchomienie

```bash
pnpm --filter @onemcp/dsh-plugin install-profile
export ONEMCP_API_KEY=omcp_live_...        # dashboard → Klucze API
export ONEMCP_URL=http://localhost:4000/mcp
export DEEPSEEK_API_KEY=...                # dostawca modelu dla dsh
npx @deepseek-ai/dsh@0.1.5-rc.3 web --profile onemcp
```

## Weryfikacja (wykonana)

- `dsh --profile onemcp --dump-config` pokazuje wiersze `onemcp-mcp`, `onemcp-skill`, `tool-bash`/`tool-fs`/`tool-fs-search`/`tool-jobs` z `disabled: true` i `sandbox-policy.mode: read-only`,
- `dsh --profile onemcp` łączy się z lokalnym gatewayem (w logach gatewaya: `initialize` 200, `tools/list` 200),
- test kontraktowy w repo (`packages/dsh-plugin/test`) sprawdza strukturę paczki, patcha i profilu.

## Czego jeszcze nie ma (OMCP-303)

Panel UI w dsh web (saldo, koszt sesji, źródła) wymaga pluginu klienckiego (`dsh-client-ui-*`, osobny bundle przeglądarkowy). Na razie koszt i źródła raportuje model zgodnie ze skillem, a saldo jest w dashboardzie onemcp. Zadanie zostaje otwarte.

## Testy

- Test kontraktowy: `pnpm --filter @onemcp/dsh-plugin test`.
- Aktualizacja wersji dsh to osobne zadanie: podbić `dshVersion`/`peerDependencies`, powtórzyć `--dump-config` i start profilu.
