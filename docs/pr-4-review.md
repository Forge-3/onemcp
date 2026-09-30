# Przegląd techniczny PR #4

PR: https://github.com/Forge-3/onemcp/pull/4. Przegląd wykonany przez agenta implementującego; **nie zastępuje review drugiej osoby wymaganego dla 🔒 w TASKS.md**. Dokument obejmuje domknięcie MFA, alertu salda i CI oraz przygotowanie stagingu; wcześniejsze zmiany analityki i konektorów mają osobne dowody w TASKS.md i opisie PR.

## Sprawdzone zabezpieczenia

- Token po haśle ma osobne audience i 300 sekund ważności; guard akceptuje wyłącznie sesję. Testy odrzucają zamianę tokenów i wygasły challenge.
- TOTP używa okna ±1 i CAS na ostatnim kroku, ograniczonego także szyfrogramem czynnika. Bariera w teście współbieżności wymusza odczyt tego samego niezużytego kroku przez oba żądania; usunięcie CAS wykrywa test mutacyjny.
- Recovery jest przechowywane jako hash i zużywane przez pojedyncze UPDATE z membership test. Równoległe żądania mają jednego zwycięzcę. Regeneracja i wyłączenie wymagają poprawnego czynnika; stare kody przestają działać.
- Guard sprawdza wersję czynnika. Reset/disable unieważnia wcześniej uwierzytelnione sesje MFA; admin bez drugiego kroku nie ma dostępu do tras platformy ani obejścia ról organizacji. Mutacja guardu i usunięcie throttle są wykrywane.
- Setup/enable blokuje wiersz User i porównuje szyfrogram, chroniąc przed nadpisaniem aktywnego czynnika. Sekret jest szyfrowany envelope encryption; kody odzyskiwania są pokazywane tylko raz.
- Enable, disable i reset zapisują zmianę czynnika i audyt w jednej transakcji. Test wstrzykujący błąd audytu potwierdza rollback zmiany; przegląd wykrył i usunął wcześniejszy podział tych operacji na dwie transakcje.
- Reset własnego MFA jest odrzucony; reset innego konta wymaga admina z MFA i zapisuje audyt. KMS rewrap obsługuje Credential i UserMfa z porównaniem poprzedniego wrapped key.
- Alert salda czyta ledger, respektuje próg i odbiorcę Policy. Lease Redis zapobiega równoległej wysyłce; błąd SMTP zwalnia wyłącznie własny lease i nie blokuje pozostałych organizacji. Testy używają serwera SMTP. Wygaśnięcie lease lub awaria po dostarczeniu, przed zapisem „sent”, może spowodować duplikat — nie jest to exactly-once SMTP.
- Przegląd wykrył logowanie treści błędu webhooka; zastąpione metadanymi, z testem błędu zawierającego atrapę sekretu.
- Kontenery CI mają unikalne etykiety, osobną konfigurację Docker, dynamiczne porty loopback, healthcheck i kontrolę połączenia hosta. Cleanup usuwa wyłącznie kontenery danego joba. Rola DB pozostaje bez BYPASSRLS.
- Staging parsuje ENV bez wykonania shell, nie nadpisuje pliku i nie wypisuje wartości. Bootstrap przekazuje hasła przez środowisko, nie argumenty CLI, zatrzymuje się przy błędzie. Projekt i obrazy są oddzielne od produkcji, ale porty wymagają dedykowanego hosta.

## Dowody i granice

Pełna lokalna bramka format/lint/build/typecheck/test/search:eval przeszła po poprawce CI; 415 testów aplikacji, 90 przypadków wyszukiwania, recall@5 = 1,000. Dodatkowo 4 testy cyklu kontenerów CI i 5 testów konfiguracji/bootstrapu stagingu. MFA ma 12 e2e i trzy wykryte mutacje. Przeglądarka Chromium sprawdzała przepływ UI z atrapą API; testy API używają rzeczywistego Postgresa i Redis.

Pierwszy błąd CI: helper Docker Desktop nieosiągalny na Linux. Poprawka przeniosła start kontenerów do kroków z konfiguracją joba. Kolejna walidacja wykryła niedozwolony kontekst runner w env joba; rozwiązanie jest wykonywane w kroku z RUNNER_TEMP. Check i slo przeszły dla 5ed872a w [przebiegu 36695404701](https://github.com/Forge-3/onemcp/actions/runs/36695404701). Odbiór końcowego PR wymaga zielonych check i slo na aktualnym commicie; nie należy przenosić wyniku wcześniejszego commita na późniejszy.

Branch protection: API GitHuba zwróciło 403 z wymogiem wyższego planu dla prywatnego repo. Nie włączono ochrony ani nie zmieniono widoczności repo. Recenzent powinien przed merge sprawdzić aktualny HEAD i oba statusy.

## Pozostałe czynności

Druga osoba musi przejrzeć w szczególności AuthGuard/JwtService/MfaService, transakcje audytu, izolację tenantów i billing. Testy nie stanowią niezależnego security review ani pentestu. Staging nie jest wdrożony bez ENV; MFA operatorzy konfigurują osobiście. SSO/SCIM, pentest, DPA, HA, Stripe live i dyżury pozostają otwarte. Rozmowy B2B nie odbyły się; bramka B0 nie przechodzi z braku danych. Szczegóły: [gotowość produkcyjna](production-readiness.md), [staging](staging.md), [walidacja B2B](b2b-validation.md).
