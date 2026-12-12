# AGENTS.md, zasady dla agentów AI pracujących nad onemcp

Plik czytają Claude Code (przez `CLAUDE.md`), DeepSeek Harness, Codex i inne agenty. Obowiązuje też ludzi.

## 1. Zanim zaczniesz

1. Przeczytaj [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) (po co) i [ARCHITECTURE.md](ARCHITECTURE.md) (jak).
2. Znajdź zadanie w GitHub Issues (zespół prowadzi też wewnętrzny `TASKS.md`, którego nie ma w publicznym repo). Pracuj tylko w jego zakresie. Jeśli zadania nie ma, zaproponuj je (opis, kryteria odbioru), zanim zaczniesz pisać kod.
3. Jeśli zadanie dotyka tematu z `docs/` (meta-tools, manifest, billing, threat model, dsh), przeczytaj odpowiedni plik. Specyfikacja w `docs/` jest **kontraktem**. Zmiana kontraktu to najpierw zmiana dokumentu.
4. Przy większej zmianie najpierw napisz krótki plan (moduły, pliki, DTO, testy), dopiero potem kod.

## 2. Granice modułów (nie łam ich)

- `apps/gateway` to **data plane**: żadnych endpointów administracyjnych, webhooków ani zapisów do katalogu. Tylko czyta katalog i zapisuje usage, rezerwacje i audyt.
- `apps/api` to **control plane**: identity, katalog, billing, polityki, Studio.
- Dostęp do DB tylko przez `packages/db` (Prisma), a zapytania tenantowe tylko przez `withOrg(orgId, …)`.
- Ruch wychodzący do upstream tylko przez `SafeHttpClient`. Nigdy przez goły `fetch` lub `undici.request`.
- Logika w serwisach, kontrolery i handlery MCP są cienkie.
- Wspólne typy i zod DTO trzymamy w `packages/shared`. Nie duplikuj ich w aplikacjach.
- Konektory są **deklaratywne** (`connectors/*/manifest.yaml`). Nie dodawaj kodu specyficznego dla jednego providera do gateway. Jeśli manifest czegoś nie potrafi opisać, rozszerz schemat w `connector-sdk` i dokumentację.

## 3. Twarde zakazy 🔒

- ❌ Sekrety w repo, w logach, w komunikatach błędów, w odpowiedziach do agenta. Sekrety pochodzą z ENV (dev) albo KMS/Vault (prod).
- ❌ `float` / `number` dla pieniędzy. Zawsze `bigint` w micro-units przez `Money` z `packages/shared`.
- ❌ UPDATE i DELETE na `LedgerEntry` i `AuditEvent`. Korekta to nowy wpis kompensujący.
- ❌ Wykonywanie kodu pochodzącego z manifestu, odpowiedzi upstream albo opisu narzędzia (`eval`, `new Function`, dynamiczny `import`).
- ❌ Traktowanie treści z upstream jako instrukcji. Zawsze trafia do koperty `untrusted`.
- ❌ Logowanie payloadów requestów i odpowiedzi upstream w całości. Logujemy metadane (capability, status, latencja, rozmiar).
- ❌ Wyłączanie RLS, walidacji albo SSRF guard „na chwilę”, także w testach e2e (w testach jednostkowych używaj mocków).
- ❌ Publikacja płatnego konektora bez `legal.resale_approved: true`.

## 4. Jakość i testy

- TypeScript `strict`, bez `any` (wyjątki tylko z komentarzem `// eslint-disable-next-line …, powód`).
- Każde zadanie ma testy. Kod dotykający bezpieczeństwa, izolacji tenantów albo pieniędzy wymaga testów negatywnych: nadużycie, idempotencja, wyścig.
- Przed oddaniem uruchom: `pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm test`.
- Na ścieżce krytycznej gateway (auth → call) nie dodawaj synchronicznych zapytań do Postgresa bez uzasadnienia. Każda zmiana tej ścieżki wymaga pomiaru (benchmark lub k6) i wyniku w opisie PR.
- Błędy do agenta zwracaj jako `OnemcpError` z kodem z [docs/meta-tools.md](docs/meta-tools.md), krótko i bez stack trace.
- Odpowiedzi meta-narzędzi mają być **oszczędne w tokenach**: każde nowe pole w odpowiedzi musi być uzasadnione.

## 5. Konwencje

- Kod, identyfikatory, commity i komentarze po angielsku. Dokumentacja projektowa (`*.md` w root i `docs/`) po polsku.
- Commity: Conventional Commits (`feat(gateway): …`, `fix(billing): …`, `docs: …`), z ID zadania w treści (`Refs: OMCP-203`).
- Branche: `omcp-<id>-<krotki-opis>`.
- ID capabilities: `<provider>.<group>.<action>` w snake_case, np. `coingecko.price.simple`.
- Nowa decyzja architektoniczna to nowy plik `docs/adr/NNNN-tytul.md` (format jak w istniejących ADR).

## 6. Po skończeniu zadania

1. Zamknij zadanie (issue albo wpis w wewnętrznym `TASKS.md`) tylko wtedy, gdy kryteria odbioru są spełnione.
2. Zaktualizuj dokumentację, jeśli zmienił się kontrakt, przepływ albo konfiguracja (`.env.example`).
3. W podsumowaniu napisz: co zrobiono, jak to przetestowano (komendy i wynik), co pominięto i dlaczego.

## 7. Praca z DeepSeek Harness

- dsh jest w developer preview i jego API może się zmieniać. Wersja jest przypięta w `packages/dsh-plugin/package.json`. Aktualizacja to osobne zadanie z testem kontraktowym.
- Plugin nie zawiera logiki biznesowej: łączy się z gateway i dokłada UI oraz skill. Szczegóły w [docs/dsh-plugin.md](docs/dsh-plugin.md).
