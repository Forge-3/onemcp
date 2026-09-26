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

## Przepływy

**Doładowanie prepaid** (webhook `checkout.session.completed`):
`stripe_clearing -X` / `wallet(org) +X`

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
