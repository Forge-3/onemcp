# CI i kontenery runnera (OMCP-002, OMCP-902)

Workflow używa runnerów GitHub `ubuntu-latest`. Repo jest publiczne, więc pull requesty z forków nie mogą trafiać na runner self-hosted. Kontenery Postgresa i Redis są uruchamiane przez `infra/ci/services.sh` po checkout i instalacji Node. Każdy job ma osobny `DOCKER_CONFIG` w `runner.temp` i etykietę `io.onemcp.ci.run` z ID przebiegu, próby i joba. Konfiguracja Dockera hosta pozostaje nietknięta; publiczne obrazy są pobierane anonimowo. Nie restartujemy Docker Desktop.

Przyczyną pierwszego błędu PR #4 był globalny helper `docker-credential-desktop.exe`, niedostępny na runnerze Linux. Deklaratywne `services:` są startowane przed krokami i używają środowiska procesu runnera, dlatego ustawienie `DOCKER_CONFIG` w późniejszym kroku nie naprawia tego startu. Jawne kroki pozwalają przekazać osobną konfigurację do CLI.

Skrypt nadaje dynamiczne porty dostępne tylko na loopback, czeka na healthchecki i sprawdza połączenie z hosta. Inicjalizuje zwykłą rolę aplikacji bez BYPASSRLS. Publikuje URL-e baz dopiero po poprawnym starcie. Błąd częściowego startu sprząta własne kontenery; krok `always()` po jobie robi to samo. Nie używa globalnego `prune` ani stałych portów środowiska deweloperskiego.

Testy: `node --test infra/ci/services.test.mjs` z atrapą CLI Docker — zakres konfiguracji i etykiet, dynamiczne porty, inicjalizacja DB, sprzątanie, błąd startu i odrzucenie niepoprawnej etykiety. Pełny odbiór to zielone `check` i `slo` na GitHubie. Błąd „CI service port is unreachable from runner” wskazuje oddzielny problem przekierowania portów Docker Desktop, który wymaga naprawy hosta lub przeniesienia runnera; nie maskujemy go obchodzeniem RLS ani wspólną bazą deweloperską.

Healthcheck Postgresa używa TCP (`pg_isready -h 127.0.0.1`), aby nie zaakceptować tymczasowego serwera inicjalizacyjnego, który obsługuje wyłącznie Unix socket i następnie się wyłącza. Taki wyścig wykrył przebieg 36697353305. Inicjalizacja roli także łączy się przez TCP. Mechanizm tymczasowego serwera opisuje [entrypoint oficjalnego obrazu](https://github.com/docker-library/postgres/blob/master/docker-entrypoint.sh).
