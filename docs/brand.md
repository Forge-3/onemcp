# Marka onemcp

Źródło prawdy dla logo, kolorów, typografii i podglądu linków. Projekt wizualny: canvas „onemcp — branding i meta” (Claude Design). Ten plik opisuje, jak marka jest zapisana w repo. Zmiana marki to najpierw zmiana tego dokumentu.

## Logo

Znak to dwa przesunięte panele: z przodu agent, za nim źródła danych. Rysowany na siatce 28 × 28:

```svg
<path d="M3 7 L13 3 V25 L3 21 Z"/>   <!-- panel przedni -->
<path d="M15 10 L25 6 V22 L15 26 Z"/> <!-- panel tylny -->
```

| Tło                  | Panel przedni  | Panel tylny    | Logotyp   |
| -------------------- | -------------- | -------------- | --------- |
| jasne (Ground, biel) | Blue `#1738c9` | Ink `#1c1e21`  | Ink       |
| ciemne (Ink)         | Sky `#8acbf3`  | `#f2f3f5`      | `#f2f3f5` |
| Blue                 | Sky `#8acbf3`  | biały          | biały     |
| jednokolorowe        | `currentColor` | `currentColor` | ten sam   |

- Logotyp: „onemcp” małymi literami, Geist 500, śledzenie −0,02 em, wysokość tekstu 0,81 wysokości znaku, odstęp 0,38.
- Pole ochronne: szerokość jednego panelu. Minimalnie: znak 16 px, logotyp ze znakiem 20 px.
- Nie zmieniamy proporcji, kolejności kolorów paneli ani kroju. Nie dodajemy cieni ani efektów.

Pliki: `apps/web/brand/mark.svg`, `mark-dark.svg`, `mark-mono.svg`. W aplikacji komponent `BrandMark.vue`.

## Kolory

Tokeny motywu są w `apps/web/src/style.css` (`@theme`). Nie wpisuj kolorów marki bezpośrednio w widokach, używaj tokenów.

| Rola      | Token               | Wartość                         | Użycie                                     |
| --------- | ------------------- | ------------------------------- | ------------------------------------------ |
| Blue      | `accent`            | `#1738c9`                       | przyciski główne, linki, okładki, obraz OG |
| Deep Blue | `accent-dark`       | `#0f2690`                       | hover akcentu                              |
| Ink       | `ink`, `fg`         | `#1c1e21`                       | tekst, nawigacja, bloki kodu               |
| Ground    | `bg`                | `#eceef1`                       | tło stron                                  |
| White     | `panel`             | `#ffffff`                       | karty, pola                                |
| Muted     | `muted`             | `#555a62`                       | opisy (kontrast 6,0:1 na Ground)           |
| Sky       | `cat-sky`           | `#8acbf3`                       | kategoria Start, `onemcp_search`           |
| Amber     | `cat-amber`         | `#f7bd62`                       | kategoria Dane, `onemcp_call`              |
| Lilac     | `cat-lilac`         | `#b4b2f4`                       | kategoria Dostęp, `onemcp_describe`        |
| Pink      | `cat-pink`          | `#e3aef0`                       | kategoria Rozliczenia, `onemcp_balance`    |
| Stany     | `ok`, `warn`, `err` | `#1e7f4f`, `#8a5300`, `#b42318` | komunikaty, trendy                         |

Kolor kategorii nigdy nie jest jedynym nośnikiem znaczenia (zawsze obok etykiety). Tekst ma kontrast co najmniej 4,5:1.

## Typografia

Geist (tekst, nagłówki, liczby) i Geist Mono (kod, identyfikatory capabilities, kwoty w tabelach), licencja SIL OFL. Fonty są w bundlu (`@fontsource-variable/*`), bo CSP (`default-src 'self'`) blokuje zewnętrzne hosty fontów. Wagi 300 (duże liczby), 400 (nagłówki i tekst), 500 (wyróżnienia, przyciski). Nagłówki: waga 400, śledzenie −0,03 em.

## Podgląd linków (Open Graph)

Discord, Slack, X, LinkedIn i komunikatory czytają statyczne meta tagi z `apps/web/index.html` i nie uruchamiają JavaScriptu. Dlatego:

- tagi są w `index.html`, nie w routerze;
- canonical i obraz OG mają `vite-ignore`, aby Vite nie przepisywał placeholdera originu jak ścieżki zasobu (także w buildzie przeznaczonym do podstawienia przez kontener);
- adresy obrazu i strony muszą być bezwzględne. W `index.html` stoi placeholder `__ONEMCP_WEB_URL__`:
  - `pnpm dev`: Vite podstawia `http://localhost:3000` (lub `WEB_PUBLIC_URL`);
  - `pnpm build` z `WEB_PUBLIC_URL`: podstawia od razu;
  - kontener `web`: `infra/nginx/40-onemcp-config.sh` podstawia `ONEMCP_WEB_URL` przy starcie (produkcja: `https://app.<ONEMCP_DOMAIN>`). Przyjmowany jest tylko czysty origin http(s). Inna wartość zostawia względne adresy i trafia do logu.
- Jeden obraz OG na całą aplikację (`og.png`, 1200 × 630). Osobne obrazy dla podstron (szablon jest na canvasie) wymagają renderowania meta tagów po stronie serwera. To osobne zadanie, jeśli landing ich potrzebuje.
- Po zmianie obrazu zmień też jego nazwę albo dodaj parametr (`og.png?v=2`). Komunikatory długo trzymają podgląd w cache.

Tytuł ma do 60 znaków, opis do 160 (sprawdza to `apps/web/src/brand.test.ts`).

## Pliki w `apps/web/public`

| Plik                           | Rozmiar    | Źródło                                |
| ------------------------------ | ---------- | ------------------------------------- |
| `og.png`                       | 1200 × 630 | `brand/og.html`                       |
| `favicon.svg`                  | wektor     | ręcznie, znak na kwadracie Blue       |
| `favicon.ico`                  | 16, 32, 48 | `brand/icon.html`                     |
| `apple-touch-icon.png`         | 180 × 180  | `brand/icon.html`                     |
| `icon-192.png`, `icon-512.png` | 192, 512   | `brand/icon.html`                     |
| `icon-maskable-512.png`        | 512 × 512  | `brand/icon.html`, znak w strefie 80% |
| `site.webmanifest`             | JSON       | ręcznie                               |

Bitmapy generuje `pnpm --filter @onemcp/web brand:render` (Chromium przez `playwright-core`, ścieżka w `CHROMIUM_PATH`). Skrypt nie jest częścią buildu: po zmianie źródeł wygeneruj pliki ponownie i zacommituj je.

## Ton

Konkretnie i liczbami, które da się sprawdzić („4 narzędzia zamiast 43 schematów”), bez superlatywów. O bezpieczeństwie spokojnie i precyzyjnie („klucz odszyfrowujemy tylko na czas wywołania”). Po polsku, terminy techniczne bez tłumaczenia (capability, endpoint MCP, BYOK).
