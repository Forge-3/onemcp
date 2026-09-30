# ADR-0016: TOTP jako drugi czynnik administratorów platformy

- Status: zaakceptowana (2026-09-30)
- Zadanie: OMCP-904

## Kontekst

Panel operatora ma uprawnienia globalne, a hasło nie wystarcza do ochrony tego dostępu. SSO/SCIM wymagają osobnej implementacji; samoocena ASVS L2 wskazuje brak MFA administratorów.

## Decyzja

TOTP RFC 6238 jest dostępny dla wszystkich kont i obowiązkowy dla uprawnień platformy w produkcji. Sekret szyfrujemy kopertowo tym samym KMS co poświadczenia, w globalnej tabeli UserMfa powiązanej z User (bez RLS tenantowego). Kontroler udostępnia konfigurację, a MfaService odpowiada za kryptografię, limity i atomowe zużycie kodów. DTO pozostają w shared.

Hasło konta z aktywnym MFA wydaje wyłącznie token oczekujący z osobnym audience i TTL 300 s. Sesja po drugim czynniku zawiera potwierdzenie i hash szyfrogramu czynnika; guard porównuje go z aktualnym czynnikiem. Dodatkowy odczyt Postgresa dotyczy tylko control plane i sesji MFA — ścieżka wywołań gateway pozostaje bez zmian. Rotacja DEK nie zmienia szyfrogramu, więc nie unieważnia sesji.

TOTP konsumujemy warunkowym UPDATE kroku; recovery przechowujemy jako hashe i usuwamy atomowo. Ponowienie konfiguracji nie może nadpisać aktywnego czynnika. Operator może resetować innego użytkownika z audytem. Awaryjny reset jedynego admina jest procedurą infrastruktury opisaną w docs/mfa.md.

## Konsekwencje

- Przejęte hasło nie daje uprawnień platformy; ukradziona sesja bez kodu nie wyłącza MFA.
- Redis i KMS są zależnościami logowania z MFA; brak usługi powoduje odmowę.
- TOTP nie jest odporny na phishing w czasie rzeczywistym. WebAuthn, SSO SAML/OIDC i SCIM pozostają przyszłymi zadaniami.
- `kms-rewrap` musi obejmować czynniki TOTP oraz poświadczenia. Ręczny reset wymaga niezależnego audytu infrastruktury.
