# ADR-0009: dashboard jako SPA Vue 3 + Vite (zamiast Nuxt 3) w MVP

- Status: zaakceptowana (2026-09-26)

## Kontekst

ARCHITECTURE.md wskazuje Nuxt 3. Dashboard to aplikacja za logowaniem (bez SEO), a API i gateway są osobnymi usługami. Nuxt 3 jest już zastąpiony przez Nuxt 4, a SSR nie daje tu wartości.

## Decyzja

`apps/web` to SPA: Vue 3 + vue-router + Vite + Tailwind 4, statycznie serwowane (nginx w obrazie `web`). Sesja: token JWT (HS256) w `localStorage`; playground i agent demo używają krótkotrwałych tokenów dostępu do gatewaya (EdDSA, 10–15 min).

## Konsekwencje

- (+) mały build (~100 kB JS), szybki start, prosty hosting statyczny, ten sam stos Vue co Nuxt (migracja możliwa bez przepisywania widoków)
- (−) token sesji w `localStorage` jest podatny na XSS; przed produkcją: ciasteczko `httpOnly` + CSRF (zadanie OMCP-807)
