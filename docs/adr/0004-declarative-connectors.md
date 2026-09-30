# ADR-0004: konektory deklaratywne (manifest), bez kodu per provider

- Status: zaakceptowana (2026-09-26)

## Kontekst

Klienci regulowani (banki) wymagają audytowalności. Chcemy dodawać źródła szybko, także z pomocą AI, bez ryzyka wykonania złośliwego kodu.

## Decyzja

Każdy konektor to wersjonowany manifest YAML walidowany schematem zod (docs/connector-manifest.md). Adaptery (openapi, http-manifest, mcp-upstream, browser) są generyczne. AI w Connector Studio generuje wyłącznie manifest, a publikację zatwierdza człowiek.

## Konsekwencje

- (+) audyt przez diff manifestów, niemutowalne wersje z `manifestHash`
- (+) brak arbitralnego kodu w runtime
- (−) źródła o nietypowym protokole wymagają rozszerzenia schematu i adaptera

## Uzupełnienie (2026-09-30): własność i widoczność konektorów (OMCP-1201, OMCP-1403)

Konektor może mieć właściciela (`Connector.ownerOrgId`, null = platforma) i widoczność `private` albo `public` (`Connector.visibility`). Prywatny konektor jest widoczny i wywoływalny wyłącznie dla organizacji właściciela.

**Decyzje**

1. **Dwie warstwy.** Baza: RLS `catalog_visibility` na `Connector`, dziedziczona przez `ConnectorVersion` i `Capability` (widoczność przez podzapytanie, więc prywatny manifest nie wycieka „bocznymi drzwiami”). Gateway: filtr w pamięci. Żadna z nich nie zastępuje drugiej.
2. **Gateway ładuje wszystko i filtruje per żądanie.** `CatalogService` czyta katalog przez `withSystem` (płaszczyzna sterowania) razem z `ownerOrgId` i `visibility`, a `isVisibleTo(cap, orgId)` decyduje przy każdym zapytaniu. Nie ma nowych zapytań do Postgresa na ścieżce auth → call (pomiar A/B: p95 wyszukiwania 1,57 → 1,48 ms, wywołania płatnego 3,83 → 3,67 ms).
3. **Jedyna droga odczytu to `CatalogService.get(id, orgId)`.** Parametr organizacji jest obowiązkowy, więc kompilator wymusza sprawdzenie widoczności w każdym nowym miejscu. Wyszukiwanie filtruje w `search` tym samym predykatem.
4. **Prywatny konektor cudzej org odpowiada dokładnie jak nieistniejący** (ten sam kod i komunikat `NOT_FOUND`), więc nie da się wyliczać cudzych identyfikatorów. Lista wyników wyszukiwania w statystykach (`SearchEvent.results`) też jest już przefiltrowana.
5. **Własność slugu jest przypisana do pierwszego właściciela.** Slugi deweloperów mają prefiks `x_` (`DEVELOPER_SLUG_PREFIX`); publikacja pod cudzym slugiem jest odrzucana jednoznacznym błędem (bez ujawniania właściciela). Wyścig dwóch publikacji nowego slugu rozstrzyga sprawdzenie po `upsert` (transakcja się wycofuje).
6. `provider.trust_tier` dewelopera jest ignorowany (zawsze `community`), a on sam nie może zatwierdzić własnej wersji ani ustawić kosztu upstream.

**Konsekwencje**

- (+) izolacja nie zależy od jednego mechanizmu; testy: RLS na bazie (`packages/db/test/catalog-visibility.rls.test.ts`), przepływ przez prawdziwy gateway i wyścig (`apps/api/test/private-connector.e2e.test.ts`), oba sprawdzone mutacyjnie
- (−) prywatny manifest jest w pamięci każdej instancji gateway (filtrowany przy odczycie). To akceptowalne, bo gateway jest zaufanym komponentem płaszczyzny danych, ale zwiększa znaczenie poprawności `isVisibleTo`
- (−) prywatny konektor musi zostać opublikowany (status `published`), żeby właściciel mógł go wywołać. Testowanie przed publikacją to osobny mechanizm (sandbox Studio)
