# SECURITY — onemcp

## Zgłaszanie podatności

Nie zgłaszaj podatności w publicznych issues. Napisz na **`<TODO: adres security, np. security@forge-3.com>`** (temat: `[onemcp] …`). Potwierdzamy odbiór w ciągu 2 dni roboczych, a wstępną ocenę przekazujemy w ciągu 7 dni. Prosimy o skoordynowane ujawnienie (90 dni).

## Model bezpieczeństwa (skrót)

onemcp stoi pomiędzy agentami AI, pieniędzmi klientów i zewnętrznymi źródłami danych. Zakładamy, że **każda z tych trzech stron może być wrogo nastawiona**. Pełny model zagrożeń: [docs/threat-model.md](docs/threat-model.md).

| Obszar                    | Kontrole                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uwierzytelnianie          | klucze API trzymane jako HMAC-SHA256 z pepperem, pokazywane raz, z rotacją i wygasaniem; OAuth 2.1 (PKCE) zgodny ze specyfikacją autoryzacji MCP; SSO (F9)    |
| Autoryzacja               | scopes per capability, polityki allow/deny per org, role w org                                                                                                |
| Izolacja tenantów         | Postgres RLS oraz filtry w serwisach; test e2e izolacji w CI                                                                                                  |
| Sekrety                   | ENV tylko w dev; w prod KMS/Vault; envelope encryption dla BYOK i kluczy platformowych; `pino.redact`                                                         |
| Egress (SSRF)             | `SafeHttpClient`: blokada prywatnych, link-local i metadata IP po rozwiązaniu DNS i przy redirectach, allowlista hostów per manifest, limity czasu i rozmiaru |
| Prompt injection          | odpowiedzi upstream w kopercie `untrusted`, review opisów capabilities, pinning hashy definicji narzędzi upstream MCP                                         |
| Łańcuch dostaw konektorów | manifesty deklaratywne (bez kodu), review człowieka przed publikacją, niemutowalne wersje z `manifestHash`                                                    |
| Pieniądze                 | ledger podwójnego zapisu, append-only, idempotencja, rezerwacje, rekoncyliacja, weryfikacja podpisów webhooków Stripe                                         |
| Audyt                     | append-only log z łańcuchem hashy, eksport do SIEM (F9)                                                                                                       |
| Transport                 | wyłącznie TLS 1.2+ (prod), HSTS, mTLS opcjonalnie dla enterprise                                                                                              |
| Dostępność                | rate limiting per org, klucz i capability, circuit breakery, limity rozmiaru                                                                                  |
| Zależności                | lockfile, `pnpm audit` w CI, Renovate, obrazy distroless (F9)                                                                                                 |

## Cele zgodności (roadmapa)

- OWASP ASVS L2 (F9)
- RODO: dane w UE, DPA, minimalizacja logów
- DORA / NIS2 / komunikat chmurowy KNF: dokumentacja dla klientów regulowanych (F9)
- SOC 2 Type I, potem Type II (po F9)
