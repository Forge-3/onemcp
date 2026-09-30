# Billing: ledger, Stripe, postpaid, BYOK

## Zasady

1. **Ledger jest źródłem prawdy.** Saldo to suma wpisów, a nie pole w tabeli.
2. **Podwójny zapis.** Każda transakcja to ≥ 2 wpisy o sumie 0.
3. **Append-only.** Nie ma UPDATE ani DELETE (trigger w DB). Korekta to transakcja kompensująca.
4. **Liczby całkowite.** `BigInt`, micro-units: 1 USD = 1 000 000.
5. **Idempotencja wszędzie.** Webhooki po `stripe_event_id`, wywołania po `(org_id, idempotency_key)`, transakcje po `tx_key`.

## Konta

| Konto             | Per org? | Znaczenie                                |
| ----------------- | -------- | ---------------------------------------- |
| `wallet`          | tak      | środki prepaid klienta (pasywa)          |
| `reserve`         | tak      | środki zablokowane na trwające wywołania |
| `receivable`      | tak      | należność od klienta postpaid            |
| `stripe_clearing` | nie      | pieniądze w drodze od Stripe             |
| `revenue_markup`  | nie      | nasza marża                              |
| `upstream_cost`   | nie      | koszty u dostawców                       |
| `promo_credit`    | nie      | środki przyznane przez operatora         |

## Przepływy

**Doładowanie prepaid** (webhook `checkout.session.completed`):
`stripe_clearing -X` / `wallet(org) +X`

**Środki przyznane przez operatora** (OMCP-1107, `POST /v1/admin/orgs/:id/credits`, tylko administrator platformy): pilotaż, gest dobrej woli albo faktura opłacona poza Stripe.
`promo_credit -X` / `wallet(org) +X` (postpaid: `receivable(org) +X`). Idempotencja po `(org, idempotencyKey)`, zdarzenie audytu `billing.credit_granted` z powodem w organizacji docelowej. Kwota od 0,01 do 100 000 USD. Korekta to osobna transakcja kompensująca, nie edycja.

**Wywołanie płatnej capability (prepaid)**

1. `reserve(est)`: szybka blokada w Redis (Lua: `available = wallet - held`; odmowa, jeśli `< est`) i zapis rezerwacji do outboxa.
2. Po sukcesie `capture(actual)`: transakcja `wallet(org) -actual` / `upstream_cost +u` / `revenue_markup +m`, a rezerwacja przechodzi w `captured`.
3. Po błędzie upstream lub timeout: `release()`, bez wpisów w ledgerze.
4. Rezerwacja bez capture/release po TTL (np. 60 s) jest zwalniana przez sweep i alarmuje.

**Postpaid**: jak wyżej, ale obciążamy `receivable(org)`. Limit to `creditLimit - receivable`. Na początku miesiąca: agregacja, potem Stripe Invoice, a po `invoice.paid`: `stripe_clearing -X` / `receivable(org) +X`.

**BYOK**: brak wpisów kosztu upstream. Opcjonalna opłata platformowa (decyzja otwarta, zob. PLAN.md).

**Zwrot i chargeback** (`charge.refunded`, `charge.dispute.created`): transakcja odwrotna do doładowania. Przy ujemnym saldzie konto trafia do stanu `restricted`.

## Rekoncyliacja

- Co minutę: suma `held` w Redis vs rezerwacje `held` w Postgresie. Rozbieżność > 0 → alert.
- Codziennie: suma `wallet` z ledgera vs saldo Stripe (balance transactions) → raport.
- Invariant w teście property-based: dla każdej transakcji `Σ amount = 0`, a saldo `wallet` nie spada poniżej 0 dla prepaid.

## Stripe: wymagania implementacyjne

- Checkout Sessions (tryb `payment`) do doładowań. Kwoty predefiniowane lub dowolne z minimum.
- Stripe Invoicing do postpaid (Customer per Org).
- Webhooki: weryfikacja podpisu (`STRIPE_WEBHOOK_SECRET`), odpowiedź 2xx dopiero po zapisie w ledgerze, tabela `ProcessedStripeEvent` do idempotencji.
- Klucze: restricted API keys z minimalnymi uprawnieniami.
- Podatki: Stripe Tax (decyzja otwarta: waluta i VAT).

## Implementacja (MVP)

- Lustro salda w Redis: `omcp:bal:{org}` (`wallet`, `held`, `limit`, `mode`), inicjalizowane raz z ledgera (prepaid: konto `wallet`, postpaid: `receivable`; dostępne = wallet + limit − held).
- Skrypty Lua (`packages/shared/src/redis-billing.ts`): `reserve` (sprawdza środki i limity dzienne/miesięczne org i klucza), `capture`, `release`, `credit` (idempotentny po `txKey`), `rate_limit` (token bucket).
- Outbox: te same skrypty robią `XADD omcp:stream:billing`, worker api księguje do ledgera (idempotentnie) i utrzymuje tabelę `Reservation` (ADR-0007).
- Capture: `wallet|receivable(org) −total`, `upstream_cost +u`, `revenue_markup +(markup + opłata platformowa)`.
- Sweep co 10 s zwalnia rezerwacje po TTL (alert), rekoncyliacja co minutę porównuje Redis z ledgerem, gdy outbox jest opróżniony (alert przy rozbieżności), alert niskiego salda raz na dzień UTC per org (log + webhook `ALERT_WEBHOOK_URL` + e-mail przez `MailerService` na `Policy.alertEmail`, jeśli ustawiony).
- Doładowania: Stripe Checkout (`STRIPE_SECRET_KEY`) albo tryb demo `BILLING_DEMO_TOPUP=true` (zakazany w production). Webhook: `checkout.session.completed`, `charge.refunded` (także częściowe), `charge.dispute.created` (org → `restricted`: tylko darmowe/BYOK), `invoice.paid`.
- Postpaid: `InvoicingService.runMonthly()` (codziennie, idempotentnie per org i okres) agreguje obciążenia `receivable` z capture poprzedniego miesiąca, tworzy fakturę (i Stripe Invoice, jeśli skonfigurowany).
- Testy: `apps/api/test/acceptance.e2e.test.ts` (100 płatnych wywołań = ledger = usage co do micro-unit, chaos), `stripe.e2e.test.ts`, `invoicing.e2e.test.ts`, `packages/db/test/ledger.test.ts` (property-based), wyścigi w `apps/gateway/test/gateway.e2e.test.ts`.

## Alert niskiego salda (OMCP-507)

Rekoncyliacja sprawdza wyłącznie organizacje prepaid z lustrem salda w Redis i skonfigurowanym `Policy.lowBalanceAlertMicros`. Źródłem kwoty jest ledger, nie lustro. Alert wysyłamy, gdy saldo jest **ściśle poniżej** progu. `Policy.alertEmail` jest opcjonalnym odbiorcą SMTP (`MAIL_TRANSPORT`, `SMTP_URL`, `MAIL_FROM`); brak adresu oznacza tylko dotychczasowy log/webhook. Postpaid nie ma tego alertu.

Deduplikacja per org i dzień UTC jest w Redis: dzierżawa 120 s obejmuje równoległe uruchomienia, a po udanym przekazaniu wiadomości SMTP klucz zachowujemy na 24 h. Błąd SMTP usuwa tylko własną dzierżawę i jest ponawiany przy kolejnej rekoncyliacji; awaria jednej organizacji nie zatrzymuje następnych. Bez Redis odmawiamy, zamiast wysyłać bez deduplikacji. Przy SMTP nie da się zapewnić dokładnie jednej dostawy: przerwanie procesu po przyjęciu wiadomości przez serwer, lecz przed potwierdzeniem w Redis może dać duplikat. Utrata Redis zeruje deduplikację. SMTP acceptance nie potwierdza dostarczenia do skrzynki; bounce/monitoring są pracą operatora.
