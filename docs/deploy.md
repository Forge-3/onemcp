# Wdrożenie produkcyjne (MVP)

Runbook dla stacku z [ADR-0011](adr/0011-hosting-mvp.md): jedna VM w UE, Docker Compose, Caddy (TLS), opcjonalnie Cloudflare przed serwerem. Pliki są w [`deploy/`](../deploy).

## Architektura

```
Internet ──► Caddy :443 ─┬─► app.<domena>  → web (nginx, dashboard)
                         ├─► api.<domena>  → api (control plane, OAuth, workery)
                         └─► mcp.<domena>  → gateway (MCP, data plane)
                                   │
                    sieć wewnętrzna: postgres (pgvector) · redis · backup
```

Na zewnątrz wystawione są tylko porty 80 i 443 (Caddy). Postgres, Redis, api i gateway są dostępne wyłącznie w sieci Dockera.

## Wymagania

- VM w UE: 2 vCPU, 4 GB RAM, 40 GB SSD (np. Hetzner CX32, OVH B2-7 albo GCP e2-medium w `europe-central2`), Ubuntu 24.04.
- Docker Engine z pluginem Compose v2.
- Domena z rekordami A/AAAA dla `app.`, `api.` i `mcp.` wskazującymi na VM.
- Otwarte porty 80 i 443 (80 jest potrzebny do wydania certyfikatu Let's Encrypt).

## Pierwsze uruchomienie

```bash
git clone https://github.com/Forge-3/onemcp.git && cd onemcp
./deploy/gen-secrets.sh                      # tworzy deploy/.env z losowymi sekretami (chmod 600)
$EDITOR deploy/.env                          # ustaw ONEMCP_DOMAIN, ACME_EMAIL, opcjonalnie Stripe
docker compose -f deploy/compose.prod.yml up -d --build
docker compose -f deploy/compose.prod.yml ps  # migrate: exited (0); pozostałe: healthy/running
```

Job `migrate` wykonuje migracje Prisma i publikuje konektory z `connectors/`. **Seed demo nie jest uruchamiany.**

Pierwszy administrator platformy i organizacja:

```bash
docker compose -f deploy/compose.prod.yml run --rm api \
  node packages/db/dist/bootstrap.js --email ops@twojafirma.pl --org "Twoja Firma"
```

Wygenerowane hasło pojawia się raz, tylko w terminalu. Zapisz je w menedżerze haseł. Własne hasło (minimum 12 znaków) podajesz przez `-e ONEMCP_ADMIN_PASSWORD=…`, a zmiana hasła wymaga flagi `--reset-password`. Polecenie jest idempotentne.

Sprawdzenie po starcie:

```bash
curl -fsS https://api.<domena>/readyz
curl -fsS https://mcp.<domena>/readyz
curl -fsS https://api.<domena>/.well-known/oauth-authorization-server | head -c 200
```

Sprawdzenie konektorów na żywym API (z serwera albo dowolnej maszyny z internetem, bez bazy):

```bash
pnpm install && pnpm build && pnpm connectors:smoke   # raport: connectors-smoke-report.json
```

Każda capability dostaje jedno wywołanie z przykładu w manifeście. `✖` oznacza zmianę po stronie API: sprawdź ścieżkę albo `response.select` w `connectors/<dostawca>/manifest.yaml`. `·` oznacza brak klucza, np. `CREDENTIAL_ETHERSCAN=… pnpm connectors:smoke`.

Następnie zaloguj się na `https://app.<domena>`, utwórz klucz API i podłącz agenta według zakładki „Podłącz agenta”.

## Konfiguracja

Wszystkie ustawienia są w `deploy/.env` (wzór: [`deploy/.env.production.example`](../deploy/.env.production.example)).

- **Tryb produkcyjny** (`NODE_ENV=production`) odmawia startu przy sekretach deweloperskich, sekretach krótszych niż 32 znaki, `http://` w publicznych URL-ach, złym kluczu KMS i przy `BILLING_DEMO_TOPUP`. Błąd konfiguracji widać w `docker compose logs api gateway`.
- **`KMS_LOCAL_MASTER_KEY`** szyfruje klucze BYOK klientów. Zrób jego kopię poza serwerem (sejf, menedżer haseł). Bez niego zapisane poświadczenia są nie do odczytania.
- **Stripe**: ustaw `STRIPE_SECRET_KEY` i `STRIPE_WEBHOOK_SECRET`, a w Stripe dodaj webhook `https://api.<domena>/webhooks/stripe` z wymaganymi zdarzeniami (checkout, refund, dispute; zobacz [billing.md](billing.md)). Bez Stripe środki przyznaje operator: „Raporty operatora” → „Przyznaj środki” (OMCP-1107, idempotentne i audytowane).
- **Poczta (zaproszenia, OMCP-809)**: `SMTP_URL` i `MAIL_FROM` są **wymagane**, bo zaproszenie to e-mail z jednorazowym linkiem (ważny 7 dni, jednokrotny, w bazie tylko jego HMAC). Api odmawia startu przy `MAIL_TRANSPORT=log` (link trafiłby do logów), bez `SMTP_URL` i z nadawcą `@localhost`. Użyj dowolnego dostawcy SMTP i adresu na domenie z SPF/DKIM/DMARC. Limity: `INVITE_MAX_PER_HOUR` (20 na organizację) i `INVITE_ACCEPT_MAX_PER_5MIN` (30 prób na IP). Wysyłka może się nie udać (odpowiedź ma wtedy `emailSent: false`): zaproszenie nadal jest na liście `GET /v1/org/invitations` i można je wysłać ponownie.
- **Rejestracja**: `ALLOW_SIGNUP=false` wyłącza samodzielne zakładanie kont. Konta tworzy wtedy bootstrap albo zaproszenia z organizacji.
- **Embeddingi**: domyślnie `hash` (offline, ADR-0010). `onnx` przy pierwszym starcie pobiera model z Hugging Face.

## KMS: Vault Transit i migracja z klucza lokalnego (OMCP-505)

`KMS_PROVIDER=vault` przenosi klucz szyfrujący (KEK) do Vaulta: proces widzi tylko klucze danych (DEK) w chwili szyfrowania i odszyfrowania, a KEK nigdy z Vaulta nie wychodzi. W bazie leży szyfrogram Vaulta (`vault:v<n>:...`), który zawiera wersję klucza, więc rotacja klucza transit nie psuje istniejących poświadczeń.

Po stronie Vaulta: włącz silnik `transit`, utwórz klucz (`vault write -f transit/keys/onemcp`) i polityką daj tokenowi tylko `update` na `transit/encrypt/onemcp` i `transit/decrypt/onemcp`. Używaj tokenu okresowego albo Vault Agenta: wygasły token zatrzymuje odszyfrowanie poświadczeń. `VAULT_ADDR` musi być `https://` (produkcja odmawia startu inaczej).

**Migracja bez przestoju** (poświadczenia zaszyfrowane kluczem lokalnym):

1. Ustaw `KMS_PROVIDER=vault` i `VAULT_*`, **zostaw** `KMS_LOCAL_MASTER_KEY`. Nowe poświadczenia trafiają do Vaulta, stare nadal się odszyfrowują.
2. Sprawdź plan: `docker compose -f deploy/compose.prod.yml exec api node apps/api/dist/cli/kms-rewrap.js --dry-run`.
3. Uruchom bez `--dry-run`. Narzędzie jest idempotentne, można je przerwać i powtórzyć. Zapisuje wiersz dopiero po sprawdzeniu, że nowy szyfrogram się odszyfrowuje, nie zatrzymuje się na pojedynczym błędzie i wypisuje tylko identyfikatory (nigdy kluczy). Kod wyjścia 1 oznacza, że któryś wiersz się nie udał.
4. Gdy raport pokazuje `alreadyCurrent` równe liczbie poświadczeń i `failed: []`, usuń `KMS_LOCAL_MASTER_KEY` i wdróż ponownie.

Zachowaj kopię starego klucza lokalnego do końca migracji: bez niego nieprzepisane poświadczenia są nieodczytywalne.

## Aktualizacja

```bash
cd onemcp && git pull
docker compose -f deploy/compose.prod.yml up -d --build   # migrate uruchamia się przed api
docker image prune -f
```

Migracje są wstecznie zgodne w ramach wersji MVP. Przed aktualizacją z nową migracją zrób ręczny backup (niżej).

## Backupy (OMCP-1105)

Kontener `backup` robi raz na dobę `pg_dump --format=custom` do `BACKUP_DIR` (domyślnie `deploy/backups/`) i usuwa pliki starsze niż `BACKUP_RETENTION_DAYS` (14 dni). Redis ma włączony AOF. Jego dane są odtwarzalne z Postgresa (outbox, ADR-0007), więc nie jest backupowany osobno.

**Kopia poza serwerem jest obowiązkowa.** Przykład z `restic` do S3 z crona hosta (co godzinę):

```bash
0 * * * * restic -r s3:https://s3.eu-central-1.amazonaws.com/onemcp-backups backup /srv/onemcp/deploy/backups
```

Backup ręczny, np. przed aktualizacją:

```bash
docker compose -f deploy/compose.prod.yml exec backup sh -c 'pg_dump -Fc -f /backups/manual-$(date -u +%Y%m%dT%H%M%SZ).dump'
```

### Odtworzenie

```bash
docker compose -f deploy/compose.prod.yml stop api gateway
docker compose -f deploy/compose.prod.yml exec backup \
  pg_restore --clean --if-exists --no-owner -d onemcp /backups/onemcp-<data>.dump
docker compose -f deploy/compose.prod.yml up -d api gateway
curl -fsS https://api.<domena>/readyz
```

Po odtworzeniu sprawdź spójność ledgera i audytu. Jako administrator platformy wywołaj w dashboardzie „Raporty operatora” → weryfikacja audytu, albo `GET /v1/admin/audit/verify` i `POST /v1/admin/jobs/reconcile`. **Procedurę odtwarzania przećwicz raz w miesiącu na osobnej VM.**

## Cloudflare (opcjonalnie)

1. DNS domeny w Cloudflare, rekordy `app`/`api`/`mcp` z włączonym proxy.
2. SSL/TLS: tryb **Full (strict)**. Caddy nadal ma własny certyfikat Let's Encrypt, bo wyzwanie HTTP-01 przechodzi przez proxy.
3. Dla `mcp.` wyłącz buforowanie i Rocket Loader. Odpowiedzi MCP to strumienie SSE.
4. Opcjonalnie reguła WAF z limitem zapytań na `api.<domena>/v1/auth/*`. API ma też własny limit logowań.

Nie przenosimy logiki do Cloudflare Workers. Uzasadnienie jest w ADR-0011.

## Operacje

| Zadanie             | Polecenie                                                                                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logi                | `docker compose -f deploy/compose.prod.yml logs -f --tail=200 api gateway`                                                                                                                                  |
| Stan usług          | `docker compose -f deploy/compose.prod.yml ps`                                                                                                                                                              |
| Restart usługi      | `docker compose -f deploy/compose.prod.yml restart gateway`                                                                                                                                                 |
| Konsola SQL (admin) | `docker compose -f deploy/compose.prod.yml exec postgres psql -U onemcp`                                                                                                                                    |
| Metryki gateway     | `docker compose -f deploy/compose.prod.yml exec gateway node -e "fetch('http://localhost:4000/metrics',{headers:{authorization:'Bearer '+process.env.METRICS_TOKEN}}).then(r=>r.text()).then(console.log)"` |

Monitoruj co najmniej: wolne miejsce na dysku (wolumeny i backupy), `readyz` obu usług (np. UptimeRobot na `https://api.<domena>/readyz` i `https://mcp.<domena>/readyz`), ważność certyfikatów i alerty z `ALERT_WEBHOOK_URL`.

## Znane ograniczenia MVP

- Utrata danych Redis jest obsłużona (wywołania nie stają, saldo odbudowuje się z ledgera, rozbieżność jest naprawiana, [ADR-0007](adr/0007-redis-streams-outbox.md)), ale niezaksięgowane zdarzenia z ostatniej ~1 s przepadają, a liczniki limitów wydatków zerują się. Replika Redis (Sentinel lub zarządzany) nadal jest potrzebna przed SLA.
- Jedna VM oznacza brak wysokiej dostępności (ADR-0011). Przed umową z SLA potrzebne są zarządzany Postgres, Redis HA (OMCP-1004) i co najmniej dwie instancje gateway.
- `KMS_PROVIDER=local`: klucz główny leży w pliku `.env` na serwerze. Zewnętrzny KMS to Vault Transit (poniżej); adaptery AWS/GCP KMS nie istnieją w tym buildzie, a produkcja odmawia startu z nimi.

## MFA operatorów

Produkcja wymaga MFA administratorów (`ADMIN_MFA_REQUIRED=true`, domyślnie 5 prób kodu na 5 minut). Pierwsze logowanie hasłem pozwala przejść do `/security` i włączyć TOTP. Procedura resetu przez innego operatora i awaryjny reset jedynego admina: [docs/mfa.md](mfa.md). Migracja KMS obejmuje poświadczenia i sekrety TOTP; przed usunięciem starego KEK sprawdź oba liczniki `credentials` i `mfa`.
