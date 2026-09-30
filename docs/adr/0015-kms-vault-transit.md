# ADR-0015: Vault Transit jako zewnętrzny KMS i migracja bez przestoju

- Status: zaakceptowana (2026-09-30)

## Kontekst

Poświadczenia BYOK klientów są szyfrowane kopertowo: losowy klucz DEK szyfruje sekret (AES-256-GCM), a DEK jest opakowany kluczem KEK. Dotąd jedyną działającą implementacją był `local`, gdzie KEK leży w pliku `.env` na serwerze. Dla klientów regulowanych (DORA, KNF) to za mało: kto ma dostęp do serwera, ma klucz do wszystkich poświadczeń. Adaptery AWS/GCP KMS były zaślepkami, które rzucały błąd przy pierwszym użyciu, czyli dopiero przy pierwszym zapisie poświadczenia klienta.

## Decyzja

1. **Vault Transit** jest wspieranym zewnętrznym KMS-em (`KMS_PROVIDER=vault`): DEK jest szyfrowany i odszyfrowywany przez API Vaulta, KEK nie opuszcza Vaulta. Działa w chmurze i on-prem, więc pasuje do obu modeli wdrożenia.
2. **AWS/GCP KMS nie mają adaptera w tym buildzie**, a konfiguracja produkcyjna **odmawia startu** z `aws-kms`/`gcp-kms`, zamiast wystartować z zaślepką. Dodanie ich to osobne zadanie, gdy pojawi się klient, który ich wymaga.
3. **Migracja bez przestoju:** `KMS_PROVIDER=vault` z pozostawionym `KMS_LOCAL_MASTER_KEY` daje `FallbackKms`: nowe klucze opakowuje Vault, stare nadal odszyfrowuje klucz lokalny (dopasowanie po `keyId`). Narzędzie `kms-rewrap` przepisuje zapisane DEK-i w tle, po czym klucz lokalny można usunąć.
4. **Przepisywanie jest bezpieczne z założenia:** idempotentne, wznawialne, zapisuje wiersz dopiero po sprawdzeniu, że nowo opakowany klucz odszyfrowuje się do tego samego DEK-a, izoluje błędy pojedynczych wierszy, ma tryb `--dry-run` i nie loguje materiału kluczy ani komunikatów sterownika. Wpis audytu zawiera tylko liczby.
5. Vault jest odpytywany bezpośrednio (nie przez `SafeHttpClient`), bo adres pochodzi z konfiguracji operatora, a nie od tenanta, a `SafeHttpClient` celowo blokuje adresy prywatne. Produkcja wymusza `https://` i silny token.

## Konsekwencje

- (+) KEK poza serwerem aplikacji, rotacja klucza w Vaulcie nie wymaga przepisywania danych, migracja bez okna serwisowego
- (+) błąd konfiguracji KMS wychodzi przy starcie, a nie przy pierwszym poświadczeniu klienta
- (−) Vault staje się zależnością dostępności: gdy jest nieosiągalny, poświadczenia BYOK nie odszyfrują się (wywołania z BYOK zawodzą, wywołania na kluczach platformy działają)
- (−) token statyczny wygasa: wymagany token okresowy albo Vault Agent (uwierzytelnianie AppRole/Kubernetes to kolejny krok)
- (−) brak adaptera AWS/GCP KMS
