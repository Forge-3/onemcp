# Security policy

## Reporting a vulnerability

**Do not report vulnerabilities in public issues, discussions or pull requests.**

Email **contact@forge-3.com** with the subject `[onemcp security] <short summary>`, or use GitHub's private vulnerability reporting ("Report a vulnerability" on the Security tab) if it is enabled for this repository. Please include:

- the affected component (`apps/gateway`, `apps/api`, a connector manifest and so on) and the version or commit,
- steps to reproduce or a proof of concept,
- the impact as you understand it.

We acknowledge reports within 2 business days and send an initial assessment within 7 days. We ask for coordinated disclosure: please give us 90 days, or until a fix is released, before publishing details. We credit reporters in the release notes unless you ask us not to.

### Scope

In scope: the code in this repository, including the gateway, control plane, dashboard, connector SDK, CLI, published connector manifests and deployment files in `deploy/`.

Out of scope: third-party upstream APIs that connectors call, findings that need a compromised host or a malicious operator account, and denial of service by volume alone.

Never test against hosted onemcp instances you do not own. Run the stack locally (see the [README](README.md)).

## Supported versions

onemcp is pre-1.0. Security fixes land on `main` only.

## Security model (summary)

onemcp sits between AI agents, customers' money and external data sources. We assume that **any of these three parties may be hostile**. The full threat model, in Polish, is in [docs/threat-model.md](docs/threat-model.md), with an OWASP ASVS L2 self-assessment in [docs/asvs-l2.md](docs/asvs-l2.md).

| Area                   | Controls                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication         | API keys stored as HMAC-SHA256 with a pepper, shown once, with rotation and expiry; OAuth 2.1 (PKCE) per the MCP authorization spec; TOTP MFA         |
| Authorization          | per-capability scopes, per-org allow/deny policies, org roles                                                                                         |
| Tenant isolation       | Postgres row-level security plus service-level filters; e2e isolation tests in CI                                                                     |
| Secrets                | environment variables in development only; KMS (Vault Transit) in production; envelope encryption for BYOK; `pino.redact`                             |
| Egress (SSRF)          | `SafeHttpClient` blocks private, link-local and metadata IPs after DNS resolution and on redirects; per-manifest host allowlist; time and size limits |
| Prompt injection       | upstream responses wrapped in an `untrusted` envelope, review of capability descriptions, hash pinning of upstream MCP tool definitions               |
| Connector supply chain | declarative manifests (no code), human review before publishing, immutable versions with `manifestHash`                                               |
| Money                  | append-only double-entry ledger, idempotency, reservations, reconciliation, Stripe webhook signature verification                                     |
| Audit                  | append-only, hash-chained audit log                                                                                                                   |
| Transport              | TLS 1.2+ only in production, HSTS                                                                                                                     |
| Availability           | rate limiting per org, key and capability; circuit breakers; size limits                                                                              |
| Dependencies           | lockfile, `pnpm audit` in CI, Dependabot                                                                                                              |
