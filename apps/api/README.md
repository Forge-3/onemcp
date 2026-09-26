# apps/api — control plane

REST `/v1/*`, OAuth 2.1 `/oauth/*`, webhooki Stripe `/webhooks/stripe`. Moduły: identity, catalog, billing, policies, audit, studio.

- Stos: NestJS 11 + Fastify, Prisma (`packages/db`), BullMQ, Stripe.
- Scaffold: OMCP-005. Funkcje: F1 (katalog), F4 (tożsamość), F5 (billing), F7 (Studio).
