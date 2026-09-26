# @onemcp/cli

Most **stdio ↔ Streamable HTTP** do gatewaya onemcp — dla klientów MCP, które nie obsługują zdalnych serwerów (np. Claude Desktop w konfiguracji `command`).

```bash
ONEMCP_API_KEY=omcp_live_... ONEMCP_URL=https://<gateway>/mcp npx -y @onemcp/cli
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "onemcp": {
      "command": "npx",
      "args": ["-y", "@onemcp/cli"],
      "env": { "ONEMCP_API_KEY": "omcp_live_...", "ONEMCP_URL": "http://localhost:4000/mcp" }
    }
  }
}
```

Cursor i Claude Code obsługują zdalne serwery HTTP bezpośrednio — tam most nie jest potrzebny (konfiguracja w dashboardzie → „Podłącz agenta”).

Lokalnie z repo (przed publikacją paczki): `pnpm --filter @onemcp/cli build && node packages/cli/dist/main.js`.

Most nie zawiera logiki: przekazuje `tools/list` i `tools/call`. Klucz trafia tylko do nagłówka `Authorization`; diagnostyka idzie na stderr (stdout to kanał MCP).
