# OWASP ASVS 4.0 L2, samoocena MVP (OMCP-903, wersja robocza)

Legenda: ✔ spełnione w kodzie i pokryte testem · ◐ częściowo · ✘ brak (zadanie).

| Obszar               | Wymaganie (skrót)                          | Stan | Dowód / uwagi                                                                                                                 |
| -------------------- | ------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| V2 Uwierzytelnianie  | hasła min. 8 znaków, bezpieczny KDF        | ✔    | scrypt N=2^15, `packages/shared/src/crypto.ts`                                                                                |
| V2                   | ochrona przed brute force                  | ✔    | throttling logowania/rejestracji per IP+e-mail, limit błędów auth w gatewayu                                                  |
| V2                   | MFA dla administratorów                    | ✔    | TOTP, KMS, jednorazowe kody i recovery, limit prób, testy e2e i mutacyjne (OMCP-904; `docs/mfa.md`)                           |
| V3 Sesje             | tokeny z krótkim TTL, podpisane            | ✔    | ciasteczko `httpOnly` `__Host-omcp_session` + CSRF, unieważnianie `jti` w Redis (OMCP-808)                                    |
| V4 Kontrola dostępu  | izolacja tenantów w DB                     | ✔    | Postgres RLS + `withOrg`, testy `packages/db/test/rls.test.ts`, `apps/api/test/isolation.e2e.test.ts`                         |
| V4                   | role i scopes                              | ✔    | role org, scopes kluczy (`call:<glob>`), testy e2e gatewaya                                                                   |
| V5 Walidacja         | walidacja wejścia po stronie serwera       | ✔    | zod (API, meta-narzędzia), ajv (argumenty capabilities)                                                                       |
| V5                   | SSRF                                       | ✔    | `SafeHttpClient`: allowlista, blokada prywatnych/metadata po DNS, pinning, redirecty, testy                                   |
| V5                   | injection w nagłówkach/ścieżkach           | ✔    | kodowanie per lokalizacja, zakaz CR/LF, `..` w ścieżce                                                                        |
| V6 Kryptografia      | szyfrowanie sekretów w spoczynku           | ✔    | AES-256-GCM, DEK per sekret, KEK w KMS (local w dev)                                                                          |
| V7 Logi              | brak sekretów i danych wrażliwych w logach | ✔    | pino `redact`, `sanitizeMessage` w błędach                                                                                    |
| V7                   | integralność logów audytu                  | ✔    | łańcuch hashy + weryfikator, trigger append-only                                                                              |
| V8 Dane              | minimalizacja, brak payloadów w logach     | ✔    | usage bez treści                                                                                                              |
| V9 Komunikacja       | TLS wszędzie                               | ◐    | wymagane w prod (reverse proxy); upstream tylko https poza dev                                                                |
| V10 Złośliwy kod     | brak wykonywania kodu z danych             | ✔    | manifest bez kodu, YAML core schema, reguła ESLint (eval/new Function)                                                        |
| V11 Logika biznesowa | limity, idempotencja, wyścigi              | ✔    | Lua atomowe rezerwacje, testy wyścigów i chaosu                                                                               |
| V12 Pliki            | limity rozmiaru                            | ✔    | body 1 MB (gateway), 6 MB (api), odpowiedź upstream 5 MB                                                                      |
| V13 API              | CORS fail-closed, nagłówki bezpieczeństwa  | ✔    | allowlista originów, helmet                                                                                                   |
| V14 Konfiguracja     | walidacja konfiguracji, zakazy w produkcji | ✔    | zod fail-fast; `EGRESS_ALLOW_PRIVATE`/`BILLING_DEMO_TOPUP` zablokowane w production                                           |
| V14                  | zależności                                 | ✔    | lockfile, `pnpm audit --prod` czysty i blokujący w CI (wysokie/krytyczne), Dependabot; CI jeszcze nie uruchomione na GitHubie |
