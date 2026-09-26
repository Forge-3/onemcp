# ADR-0003: cztery meta-narzędzia zamiast eksponowania wszystkich narzędzi

- Status: zaakceptowana (2026-09-26)

## Kontekst

Agregacja wielu serwerów MCP przez proste „sklejenie” list narzędzi zalewa kontekst modelu i pogarsza trafność wyboru narzędzia. Celem onemcp jest oszczędność kontekstu.

## Decyzja

Gateway wystawia `onemcp_search`, `onemcp_describe`, `onemcp_call`, `onemcp_balance` (kontrakt: docs/meta-tools.md). Wyszukiwanie zwraca krótkie karty, a pełne schematy są dostępne na żądanie.

## Konsekwencje

- (+) stały, mały koszt kontekstu niezależnie od rozmiaru katalogu
- (+) naturalne miejsce na billing, polityki i shaping odpowiedzi
- (−) dodatkowy krok (search) przed wywołaniem. Mitygacja: karty zawierają skrót argumentów, więc często można pominąć `describe`
- (−) niektórzy klienci MCP lepiej radzą sobie z natywnymi narzędziami. W przyszłości możliwy tryb „pinned tools”: org wybiera kilka capabilities eksponowanych bezpośrednio
