# Staging i odbiór operacyjny (OMCP-1108)

Stan: przygotowana procedura, środowisko nieodebrane. Wdrożenie wymaga rzeczywistego hosta, domeny, SMTP, Vault i dwóch operatorów. Nie używamy innych kontenerów użytkownika jako stagingu. Wzór konfiguracji: [ENV](../deploy/.env.staging.example). Plik `deploy/.env.staging` jest ignorowany przez git.

## Konfiguracja

```bash
node deploy/staging.mjs init       # losowe sekrety, tryb 0600, nigdy nie nadpisuje istniejącego pliku
$EDITOR deploy/.env.staging
node deploy/staging.mjs check      # wypisuje wyłącznie nazwy brakujących pól
node --test deploy/staging.test.mjs
```

Uzupełnij `STAGING_SSH_HOST` (alias SSH lub user@host), `STAGING_REMOTE_DIR`, domenę, ACME e-mail, dwa różne e-maile operatorów, nadawcę i URL SMTP, adres HTTPS i token Vault Transit oraz nazwę klucza. Klucz Vault i token powinny należeć do stagingu; nie używaj kluczy produkcyjnych. Walidator nie sprawdza DNS, uprawnień Vault ani dostarczalności poczty. Zachowaj wygenerowane hasła operatorów w menedżerze haseł. Nie wklejaj konfiguracji do czatu ani opisów PR.

Host musi mieć wolne porty 80/443 i DNS `app.`, `api.`, `mcp.` wskazujący na niego. Nakładka izoluje nazwy projektu, wolumeny i obrazy, ale nie porty Caddy — wymaga dedykowanego hosta. Konto SSH powinno pozwalać na Docker Compose. Przenieś checkout zatwierdzonego commita i plik ENV przez SSH, zachowując tryb 0600. Nigdy nie wykonuj `source` pliku ENV.

## Start na hoście stagingu

W katalogu checkoutu:

```bash
node deploy/staging.mjs check
docker compose --env-file deploy/.env.staging -p onemcp-staging \
  -f deploy/compose.prod.yml -f deploy/compose.staging.yml config --quiet
docker compose --env-file deploy/.env.staging -p onemcp-staging \
  -f deploy/compose.prod.yml -f deploy/compose.staging.yml up -d --build
node deploy/staging.mjs bootstrap
```

Start uruchamia migracje i publikację katalogu przed API; nie dodaje danych demo. Bootstrap dwóch kont jest idempotentny, podaje hasła wyłącznie przez środowisko procesu i nie wypisuje wyniku CLI zawierającego dane. Nie resetuje istniejących haseł. Organizacja operatorów ma slug `onemcp-staging`. Dalsze polecenia skracamy funkcją:

```bash
staging() {
  docker compose --env-file deploy/.env.staging -p onemcp-staging \
    -f deploy/compose.prod.yml -f deploy/compose.staging.yml "$@"
}
staging ps
```

## Odbiór przez operatorów

Każdy operator loguje się samodzielnie do `https://app.<domena>/security`, włącza TOTP na własnym urządzeniu i przechowuje kody odzyskiwania oddzielnie od niego. Sprawdza ponowne logowanie drugim krokiem, dostęp do konsoli admina i jednorazowy kod odzyskiwania. Konto bez MFA musi dostawać `403 MFA_REQUIRED`. Reset drugiego operatora wymaga uwierzytelnionego MFA i pozostawia audyt; reset własnego konta jest odrzucany. Procedura awaryjna jedynego operatora: [MFA](mfa.md). Sekretu TOTP ani kodów nie dołączaj do protokołu odbioru.

Sprawdź `/readyz` API i gateway przez HTTPS, brak publicznego Postgresa/Redis/metrics, zaproszenie na rzeczywistą skrzynkę i dostarczenie alertu niskiego salda na adres polityki. Potwierdź SPF/DKIM/DMARC u dostawcy SMTP. Utwórz testowe poświadczenie i MFA z Vault; sprawdź ponowne logowanie po restarcie API. Przy rotacji sprawdź `kms-rewrap --dry-run`, następnie migrację obejmującą Credential i UserMfa oraz logowanie po niej. Nie kasuj poprzedniego klucza przed odbiorem migracji.

## Próba odtworzenia bez nadpisania stagingu

```bash
staging exec -T postgres pg_dump -U onemcp -Fc -f /tmp/staging-drill.dump onemcp
staging exec -T postgres createdb -U onemcp onemcp_restore_drill
staging exec -T postgres pg_restore -U onemcp -d onemcp_restore_drill /tmp/staging-drill.dump
staging exec -T postgres psql -U onemcp -d onemcp_restore_drill -v ON_ERROR_STOP=1 \
  -c 'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '\''onemcp_app'\'';'
staging exec -T postgres psql -U onemcp -d onemcp_restore_drill -v ON_ERROR_STOP=1 \
  -c 'SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relrowsecurity;'
```

Istniejąca baza `onemcp_restore_drill` powinna zatrzymać procedurę; nie zastępuj jej automatycznie. Porównaj liczby UserMfa, Credential, LedgerEntry i AuditEvent z bazą źródłową. Następnie na odizolowanej instancji aplikacji wskazującej odtworzoną bazę i osobny Redis zweryfikuj łańcuch audytu, uzgodnienie salda, odszyfrowanie testowego poświadczenia i logowanie MFA. Sam poprawny `pg_restore` nie dowodzi poprawności tych przepływów. Zapisz czas odtworzenia i wynik; kopię przenieś poza host do szyfrowanego magazynu. Usuń tylko bazę próbną i dump po odbiorze, nigdy bazę `onemcp`.

## Protokół odbioru

| Kontrola                               | Wynik        | Dowód / osoba / data |
| -------------------------------------- | ------------ | -------------------- |
| Host, DNS, TLS i healthchecki          | nie wykonano | —                    |
| Migracje i katalog                     | nie wykonano | —                    |
| Dwa konta, TOTP i recovery             | nie wykonano | —                    |
| SMTP: zaproszenie i alert salda        | nie wykonano | —                    |
| Vault: zapis, odczyt i rotacja         | nie wykonano | —                    |
| Backup poza hostem i próba odtworzenia | nie wykonano | —                    |
| Monitoring, alarm i dyżur              | nie wykonano | —                    |

Odbiór OMCP-1108 następuje dopiero po uzupełnieniu dowodów. Wymagania prawne, pentest i HA pozostają w [gotowości produkcyjnej](production-readiness.md).
