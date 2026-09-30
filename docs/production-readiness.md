# Gotowość produkcyjna onemcp

Stan kodu: 2026-09-30. Ten dokument jest przeglądem repozytorium, nie potwierdzeniem wdrożenia, certyfikacją ani wynikiem pentestu. Lokalnie przechodzące testy nie dowodzą dostępności ani konfiguracji środowiska produkcyjnego.

## Gotowe w kodzie

| Obszar               | Implementacja i dowód                                                                                                     | Granica                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Izolacja             | Postgres RLS i `withOrg`; prywatne konektory filtrowane w search/describe/call; testy izolacji oraz mutacyjne (OMCP-1403) | Trzeba zweryfikować role DB i konfigurację wdrożenia                                                                     |
| Uwierzytelnianie     | scrypt, sesje httpOnly z CSRF i unieważnianiem, OAuth 2.1/PKCE, scopes kluczy                                             | SSO SAML/OIDC oraz SCIM otwarte                                                                                          |
| Administratorzy      | MFA TOTP wymagane w produkcji, szyfrowanie KMS, jednorazowe recovery, limity i wyścigi, reset z audytem (OMCP-904)        | TOTP podatny na phishing; osoby muszą skonfigurować urządzenia i zachować recovery                                       |
| Sekrety              | Envelope encryption, Vault Transit, migracja DEK dla Credential i UserMfa, produkcyjna walidacja konfiguracji (OMCP-505)  | Konto Vault/KMS, polityki, bezpieczne dostarczenie i odnawianie tokenu wymagają operatora; adaptery AWS/GCP nie istnieją |
| Ruch wychodzący      | SafeHttpClient, allowlist, SSRF guard, limity odpowiedzi, timeouty i circuit breaker                                      | Allowlisty i sieć docelowego wdrożenia muszą zostać sprawdzone                                                           |
| Rozliczenia          | Ledger append-only z micro-units/bigint, rezerwacje Lua, idempotencja, testy wyścigów; wykrywanie i naprawa lustra Redis  | Utrata outboxa przy awarii Redis nadal wymaga oceny ryzyka i infrastruktury HA                                           |
| Stripe               | Checkout, podpisane webhooki, zwroty, chargeback i invoicing, testy lokalne (OMCP-503/504)                                | Stripe live, webhook, klucze restricted oraz VAT/podatki wymagają realnego konta i odbioru                               |
| Alert niskiego salda | MailerService z SMTP, próg i adres z Policy, deduplikacja dzienna i ponawianie błędów wysyłki (OMCP-507)                  | Dostarczalność, SPF/DKIM/DMARC i obsługa odbić zależą od domeny oraz SMTP                                                |
| Audyt                | Hash-chain, append-only, weryfikacja i eksport SIEM (OMCP-901)                                                            | Dostępność i retencja eksportów wymagają procesu operacyjnego                                                            |
| Testy i zależności   | Bramka format/lint/build/typecheck/test/search:eval, blokujący audit w CI, przypięte zależności                           | CI check/slo przeszło na GitHubie dla 5ed872a; branch protection wymaga wyższego planu repo (API 403)                    |
| Wydajność            | Lokalny k6: p95 search 2,91 ms, 0% błędów, 1001/1001 sprawdzeń przy 50 req/s (OMCP-902)                                   | Nie jest to produkcyjny test SLA; call nie jest częścią bramki CI z żywym upstreamem                                     |
| Wdrożenie            | Obrazy runtime/web, Compose, reverse proxy, readiness, metryki i procedury backup/restore                                 | Jedna VM nie daje HA; Helm/distroless/air-gapped pozostają otwarte                                                       |

## Wymaga ludzi i infrastruktury przed uruchomieniem

| Warunek                                         | Właściciel do wyznaczenia                                     | Dowód odbioru                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Pentest zewnętrzny (OMCP-903)                   | Osoba odpowiedzialna za bezpieczeństwo + niezależny wykonawca | Raport, triage i zamknięte istotne ustalenia; samoocena ASVS nie zastępuje pentestu                                           |
| Przegląd prawny, DPA i podprocesorzy (OMCP-906) | Prawnik / osoba odpowiedzialna za ochronę danych              | Zatwierdzone dokumenty i warunki retencji; deklaracje DORA/NIS2/KNF/RODO wymagają oceny konkretnego wdrożenia                 |
| Płatne konektory                                | Osoba odpowiedzialna za umowy                                 | Pisemna zgoda resale i `legal.resale_approved: true`; bez tego brak publikacji płatnego konektora                             |
| Branch protection i CI                          | Maintainer repo                                               | Wymagane kontrole dla PR, zakaz obejścia, uruchomiony workflow i zielony wynik dla gałęzi                                     |
| HA Postgres i Redis (OMCP-1004)                 | Operator infrastruktury                                       | Repliki, failover, backupy poza hostem, przetestowany restore oraz zaakceptowane RPO/RTO                                      |
| Vault/KMS                                       | Operator infrastruktury                                       | Własne konto/usługa, polityka minimalnych uprawnień, rotacja KEK i okresowego tokenu / Vault Agent, test migracji obu zbiorów |
| Stripe live (OMCP-503/504)                      | Osoba odpowiedzialna za płatności                             | Realne doładowanie, webhook, zwrot i faktura; uzgodnione podatki oraz warunki płatności                                       |
| Monitoring i dyżury                             | Zespół operacyjny                                             | Alarmy readyz/latencji/błędów/ledger/Redis/KMS/dysku, przetestowane kanały, osoba reagująca i eskalacja                       |
| Domena, TLS i SMTP                              | Operator domeny / infrastruktury                              | DNS, certyfikaty, nadawca SMTP, SPF/DKIM/DMARC, dostarczone zaproszenie i alert                                               |
| Konta operatorów                                | Administratorzy platformy                                     | Co najmniej dwóch operatorów z MFA, recovery poza aplikacją, przećwiczony reset awaryjny                                      |

Nie ma tu potwierdzenia, że którekolwiek z tych działań zostało wykonane poza repozytorium. Właściciele, terminy i parametry SLA/RPO/RTO muszą zostać ustaleni przez ludzi.

## Otwarte funkcje enterprise

- SSO SAML/OIDC i SCIM (pozostała część OMCP-904).
- Helm, distroless i pełny tryb air-gapped (OMCP-905).
- Polityki i zatwierdzanie akcji zapisujących, budżety per zespół/agent i pozostałe funkcje F14 są zależne od bramek B0/B1 w TASKS.md; nie traktujemy ich jako dostarczonych.
- WebAuthn, obsługa SMTP bounce i adaptery AWS/GCP KMS nie są dostarczone.

## Decyzja o uruchomieniu

Kod nadaje się do dalszej weryfikacji na kontrolowanym środowisku pilota. Uruchomienie dla klientów regulowanych albo zobowiązanie do SLA wymaga odbioru warunków z powyższej tabeli. Repo nie jest dowodem przejścia security review klienta ani zgodności prawnej.

Procedury wdrożenia i odtworzenia: [deploy.md](deploy.md). MFA i reset awaryjny: [mfa.md](mfa.md). Zagrożenia: [threat-model.md](threat-model.md). Samoocena: [asvs-l2.md](asvs-l2.md). Zadania i bramki: [TASKS.md](../TASKS.md).

## Materiały do następnych kroków

Staging: [konfiguracja i protokół odbioru](staging.md). Walidacja rynku: [kandydaci, rozmowy i oferta pilota](b2b-validation.md). Oba procesy pozostają nieodebrane; same materiały nie potwierdzają wdrożenia ani popytu.
