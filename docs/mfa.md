# MFA administratorów platformy (OMCP-904)

TOTP zgodny z RFC 6238: SHA-1, 6 cyfr, krok 30 s i okno ±1. To drugi czynnik logowania dla każdego użytkownika, który go włączy. Dla uprawnień administratora platformy jest obowiązkowy w produkcji. SSO SAML/OIDC i SCIM nie są zaimplementowane.

## Konfiguracja i zachowanie

`ADMIN_MFA_REQUIRED` bez wartości oznacza obowiązek na produkcji; `false` jest na produkcji odrzucane. Dev/test domyślnie nie wymagają MFA. `MFA_THROTTLE_MAX=5` ogranicza wszystkie próby kodu użytkownika (także aktywację i akcje wrażliwe) do 5 na 300 s; okno jest liczone od pierwszej próby, również poprawne próby są liczone. Restart logowania nie usuwa limitu. Dodatkowy limit weryfikacji per IP wynosi `AUTH_THROTTLE_MAX × 3` na 300 s. Brak Redis/KMS oznacza odmowę, a nie ominięcie kontroli.

Admin bez drugiego czynnika może zalogować się hasłem do konfiguracji MFA i zwykłych funkcji swojej organizacji. Trasy `@PlatformAdmin` odmawiają kodem `FORBIDDEN` (HTTP 403, wiadomość `MFA_REQUIRED: …`), a obejście ról org nie działa. Dashboard kieruje do `/security`. `user.mfaRequired` w informacji sesji służy temu przekierowaniu; `user.mfa` informuje, czy sesja przeszła drugi czynnik. Backend pozostaje źródłem uprawnień.

1. `POST /v1/auth/mfa/setup` (sesja) wydaje sekret i `otpauthUrl` do importu w aplikacji. Sekret jest zaszyfrowany KMS przed zapisem w `UserMfa`. Kolejny setup zastępuje tylko nieaktywną konfigurację.
2. `POST /v1/auth/mfa/enable` z `{code}` potwierdza aplikację, wydaje nową sesję i 10 kodów odzyskiwania. Stara sesja jest unieważniona. Kody pokazujemy raz, do zapisania poza aplikacją.
3. Logowanie konta z aktywnym MFA zwraca HTTP 200 `{mfaRequired:true,mfaToken}` bez nowego ciasteczka i bez sesji. Token jest ważny 300 s i ma audience `onemcp-mfa-pending`.
4. `POST /v1/auth/mfa/verify` z `mfaToken` i dokładnie jednym z `code` / `recoveryCode` wydaje sesję z potwierdzonym MFA. Dla web token sesji jest wyłącznie w ciasteczku httpOnly; klienci Bearer otrzymują go w odpowiedzi. Token oczekujący nie działa jako sesja, ani odwrotnie.
5. `GET /v1/auth/mfa` zwraca tylko `enabled`, `pendingSetup`, `recoveryCodesLeft`. Nigdy nie odczytuje sekretu ani kodów odzyskiwania.
6. `POST /v1/auth/mfa/recovery-codes` wymaga kodu lub recovery i unieważnia wszystkie wcześniejsze kody. `POST /v1/auth/mfa/disable` wymaga tego samego dowodu, usuwa czynnik i wydaje sesję bez MFA.

Każdy zaakceptowany krok TOTP może zostać użyty tylko raz — również kod użyty do aktywacji. Przy ponownej próbie zaczekaj na następny kod w aplikacji. Recovery ma 60 bitów losowości i jest zapisane tylko jako hash SHA-256. Równoległe użycie tego samego kodu może wygrać raz. Sesje potwierdzone są związane z konkretnym szyfrogramem czynnika; reset, wyłączenie i ponowna konfiguracja odbierają wcześniejszym sesjom dostęp. Sesje bez MFA mają wyłącznie swoje zwykłe uprawnienia organizacji.

## Reset przez operatora

Inny administrator z potwierdzonym MFA może wykonać `DELETE /v1/admin/users/:userId/mfa` po zweryfikowaniu tożsamości użytkownika poza aplikacją. Reset własnego konta tą trasą jest zabroniony. Zapis audytu: `user.mfa_reset` z aktorem i identyfikatorem użytkownika, bez sekretów. Użytkownik loguje się hasłem i ponownie konfiguruje czynnik; przed konfiguracją nie ma uprawnień operatora. Aktywacja i wyłączenie zapisują odpowiednio `user.mfa_enabled` i `user.mfa_disabled`.

### Jedyny administrator stracił urządzenie i wszystkie kody

To procedura ręczna dla operatora infrastruktury, z niezależną weryfikacją tożsamości i zapisem incydentu. Nie wyłączaj wymogu MFA ani kontroli dostępu.

1. Ustal identyfikator użytkownika z zaufanego źródła. Zapisz uzasadnienie i wykonawcę w systemie incydentów, potwierdź uprawnienie do resetu.
2. Połącz się administracyjnym kontem DB z właściwym środowiskiem. W transakcji usuń **wyłącznie** wiersz `UserMfa` tej osoby, np. przez parametr SQL: `DELETE FROM "UserMfa" WHERE "userId" = $1`. Nie usuwaj użytkownika, audytu ani ledgera. Sprawdź, że usunięto jeden wiersz.
3. Potwierdzone wcześniej sesje zostaną odrzucone przez API; użytkownik loguje się hasłem, konfiguruje nowy TOTP i zapisuje nowe recovery. Zweryfikuj dostęp do operatora i zamknij incydent.

Ręczny SQL nie zapisuje automatycznie zdarzenia `AuditEvent`; dowodem jest zapis incydentu oraz audyt administracyjnego dostępu do bazy. Rutynowo utrzymuj co najmniej dwóch administratorów z osobnymi czynnikami i przechowuj recovery w bezpiecznym miejscu.

## Rotacja KMS

`pnpm kms:rewrap` / `node apps/api/dist/cli/kms-rewrap.js --dry-run` obejmuje zarówno `Credential`, jak i `UserMfa` (aktywne oraz oczekujące). Wynik zawiera oddzielne liczniki `credentials` i `mfa`, błędy powodują niezerowy exit code. Usuń stary KEK dopiero po sprawdzeniu obu zbiorów. Rewrap nie zmienia szyfrogramu sekretu, kroków, recovery ani wersji sesji. Wyścig zmiany czynnika powoduje błąd tego wiersza, który należy ponowić. Procedura migracji local → Vault: `docs/deploy.md`, ADR-0015.

## Weryfikacja

`packages/shared/src/totp.test.ts` — wektory RFC, okno czasu i replay. `apps/api/test/mfa.e2e.test.ts` — pełny przepływ, ciasteczko, sekrety w spoczynku, granice tokenów, throttle, wyścigi TOTP/recovery/enable, role, disable i reset z audytem. Wyścig TOTP synchronizuje odszyfrowanie obu żądań przed CAS. Kontrole mutacyjne: usunięcie warunku `lastStep`, wymogu MFA w guardzie i limitu prób musi powodować porażkę właściwych testów. `kms-rewrap.e2e.test.ts` — dry-run, błędny klucz, oba stany czynnika, odszyfrowanie bez starego KEK i idempotencja.

Weryfikacja lokalna 2026-09-30: 23/23 testy ukierunkowane (MFA, konfiguracja, KMS), 3/3 mutacje wykryte. Chromium z atrapami API: logowanie recovery, przekierowanie admina, konfiguracja/aktywacja, jednorazowy pokaz recovery i reload, reakcja na 403 i disable. Prawdziwe API/Postgres/Redis pokrywa osobny zestaw e2e. Pełne bramki repo: format/lint/build/typecheck/test/search:eval przeszły; 510 testów, recall@5=1,000 dla 90 przypadków.

Zmiana stanu MFA (enable, disable, reset operatora) i jej wpis audytu są w jednej transakcji. Błąd audytu wycofuje zmianę czynnika. Kod uwierzytelniający użyty do disable może zostać zużyty przed błędem; ponowienie wymaga nowego poprawnego kodu.
