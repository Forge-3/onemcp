# ADR-0011: hosting produkcyjnego MVP — kontenery na jednej maszynie w UE, Cloudflare przed nimi

- Status: zaakceptowana (2026-09-28)

## Kontekst

Po demo potrzebujemy pierwszego środowiska produkcyjnego dla kilku klientów pilotażowych. Wymagania z architektury:

- gateway (data plane) i API (control plane) to długo żyjące procesy Node (NestJS + Fastify),
- Postgres z RLS i pgvector, Redis z Lua, Streams i grupami konsumentów (ADR-0007),
- workery (outbox → ledger, sweep rezerwacji, rekoncyliacja) działają ciągle,
- ruch do upstream idzie wyłącznie przez `SafeHttpClient` z pinningiem DNS i blokadą adresów prywatnych,
- dane klientów w UE (RODO; DORA/KNF u klientów finansowych).

Rozważane opcje:

| Opcja                                             | Za                                                                                                                                | Przeciw                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers (cały backend)                 | brak serwerów, globalny edge                                                                                                      | brak własnego resolvera DNS i kontroli adresu docelowego (SSRF guard z pinningiem DNS nie do przeniesienia), brak ioredis/Lua/Streams bez przepisania, brak długo żyjących workerów, NestJS nie działa w workerd; w praktyce przepisanie gateway i billingu |
| Cloud Run / Fargate + zarządzany Postgres i Redis | zarządzane, skalowanie                                                                                                            | 3 usługi zarządzane od pierwszego dnia (koszt od ok. 100 USD/mies.), workery wymagają „always-on CPU”, więcej IaC do utrzymania                                                                                                                             |
| Kubernetes (Helm)                                 | standard u klientów on-prem                                                                                                       | za ciężki na pilotaż; zostaje jako OMCP-905                                                                                                                                                                                                                 |
| **Jedna VM w UE + Docker Compose + Caddy**        | ten sam obraz co w demo, pełny Postgres/Redis, TLS automatycznie, koszt kilkunastu–kilkudziesięciu EUR/mies., wdrożenie w godzinę | pojedynczy punkt awarii, backupy i aktualizacje OS po naszej stronie                                                                                                                                                                                        |

## Decyzja

1. **Produkcyjne MVP działa jako Docker Compose na jednej VM w UE** (np. Hetzner/OVH/GCP `europe-central2`). Pliki w `deploy/`: `compose.prod.yml`, `Caddyfile`, `.env.production.example`. Runbook: [docs/deploy.md](../deploy.md).
2. **Trzy subdomeny jednej domeny**: `app.` (dashboard), `api.` (control plane, OAuth AS), `mcp.` (gateway). Caddy terminuje TLS (Let's Encrypt) i robi reverse proxy. Subdomeny są „same-site”, co pozwala trzymać sesję dashboardu w ciasteczku `httpOnly` (OMCP-808).
3. **Cloudflare tylko przed serwerem** (DNS, proxy, WAF, ochrona DDoS). Nie przenosimy logiki do Workers. Dashboard można później serwować z Cloudflare Pages, bo obraz `web` czyta konfigurację w runtime (`/config.js`).
4. Postgres i Redis domyślnie w kontenerach na tej samej VM (wolumeny, AOF), z codziennym `pg_dump` i kopią poza serwer. Przejście na zarządzane bazy to zmiana `DATABASE_URL`/`REDIS_URL`, bez zmian w kodzie.
5. Obrazy są te same co w demo. Tryb produkcyjny wymusza konfiguracja: `NODE_ENV=production` odrzuca domyślne sekrety deweloperskie, `http://` w publicznych URL-ach i tryb demo doładowań.

## Konsekwencje

- (+) szybkie i tanie uruchomienie pilotażu bez przepisywania kodu, pełna zgodność z testami i demo
- (+) ścieżka dalej: te same obrazy → Cloud Run/Kubernetes (OMCP-905), zarządzany Postgres/Redis (OMCP-1004)
- (−) jedna maszyna = brak HA; akceptowalne dla pilotażu z SLA „best effort”, do zmiany przed pierwszą umową z SLA
- (−) patchowanie OS, rotacja backupów i monitoring dysku są po naszej stronie (runbook)
