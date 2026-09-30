# apps/api, control plane

NestJS + Fastify. Zasoby tenantowe tylko przez `withOrg`; operacje międzytenantowe przez jawne `withSystem(reason)`.

| Obszar           | Endpointy                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tożsamość        | `POST /v1/auth/signup`, `POST /v1/auth/login`, `POST /v1/auth/switch-org`, `GET /v1/me`, `GET/PATCH /v1/org`, `GET/POST /v1/org/members`                                                                                  |
| Klucze API       | `GET/POST /v1/api-keys`, `POST /v1/api-keys/:id/rotate`, `DELETE /v1/api-keys/:id`                                                                                                                                        |
| BYOK             | `GET/POST /v1/credentials`, `DELETE /v1/credentials/:id`                                                                                                                                                                  |
| Polityki         | `GET/PUT /v1/policies`                                                                                                                                                                                                    |
| Billing          | `GET /v1/billing/balance`, `POST/GET /v1/billing/topups`, `GET /v1/billing/ledger`, `GET /v1/billing/invoices`, `POST /webhooks/stripe`                                                                                   |
| Zużycie, audyt   | `GET /v1/usage?days=`, `GET /v1/audit[?format=jsonl]`                                                                                                                                                                     |
| Katalog / Studio | `GET /v1/catalog`, `GET /v1/admin/catalog/versions[/:id]`, `POST /v1/admin/catalog/import` (manifest/openapi/har/mcp), `…/:id/test`, `…/:id/approve`, `…/:id/reject`, `POST /v1/admin/catalog/connectors/:slug/deprecate` |
| Operator         | `GET /v1/admin/reports/margin`, `GET /v1/admin/orgs`, `GET /v1/admin/audit/verify`, `POST /v1/admin/jobs/{reconcile,sweep,invoicing}`                                                                                     |
| OAuth 2.1 (MCP)  | `/.well-known/oauth-authorization-server`, `POST /oauth/register`, `GET/POST /oauth/authorize`, `POST /oauth/token`, `GET /oauth/jwks`                                                                                    |
| Playground       | `POST /v1/playground/token` (token do gatewaya), `GET/POST /v1/playground/agent` (agent demo, wymaga `ANTHROPIC_API_KEY`)                                                                                                 |

Workery (w procesie api, `WORKERS_ENABLED`): outbox rozliczeń → ledger, usage/audyt, sweep rezerwacji, rekoncyliacja, alerty, faktury postpaid, auto-review konektorów MCP po zmianie definicji narzędzi.

## Zaproszenia do organizacji (OMCP-809)

| Endpoint                                                    | Rola         | Opis                                                                                                                                            |
| ----------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/org/members` `{ email, role }`                    | owner, admin | tworzy zaproszenie i wysyła e-mail z jednorazowym linkiem; nie zwraca hasła ani tokenu; `role` to `admin`, `member` lub `billing` (nie `owner`) |
| `GET /v1/org/invitations`                                   | owner, admin | oczekujące zaproszenia                                                                                                                          |
| `DELETE /v1/org/invitations/:id`                            | owner, admin | unieważnia zaproszenie                                                                                                                          |
| `GET /v1/invitations/preview?token=`                        | publiczny    | organizacja, rola i to, czy potrzebne jest hasło (token jest poświadczeniem)                                                                    |
| `POST /v1/invitations/accept` `{ token, password?, name? }` | publiczny    | przyjmuje zaproszenie; nowe konto wymaga hasła, istniejące dołącza samym tokenem                                                                |

Token ma 256 bitów, wygasa po 7 dniach, działa raz, a w bazie jest tylko jego HMAC. Każdy błędny link (nieznany, użyty, unieważniony, wygasły) daje tę samą odpowiedź.
