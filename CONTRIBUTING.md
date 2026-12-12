# Contributing to onemcp

Thanks for your interest in onemcp. This guide covers how to set up the project, what we expect from a change, and the license terms for contributions.

## Before you start

- **Bugs and ideas:** open an issue first, using one of the templates. For anything larger than a small fix, wait for a maintainer to agree on the approach before writing code, so your work doesn't go to waste.
- **Security issues:** never in public issues. Follow [SECURITY.md](SECURITY.md).
- **Engineering rules:** read [AGENTS.md](AGENTS.md). It applies to people as well as AI agents, and covers module boundaries, hard rules (secrets, money as `bigint`, append-only ledger and audit, no code execution from manifests) and test expectations. The design documents in `docs/` are the contract. Changing a contract starts with changing the document. They are written in Polish; English contributions to them are welcome too.

## Development setup

Requirements: Node.js ≥ 22.19 (see `.nvmrc`), pnpm 10 (`corepack enable`) and Docker.

```bash
pnpm install
pnpm infra:up      # Postgres + pgvector, Redis
pnpm demo          # build, generate .env, migrate, seed, publish connectors, start
```

See the [README](README.md) for ports, demo accounts and how to connect an MCP client.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Keep the change focused on one problem. Unrelated refactors belong in separate pull requests.
3. Add tests. Code that touches security, tenant isolation or money also needs negative tests: abuse, idempotency and races.
4. Run the full gate locally before pushing:

   ```bash
   pnpm format:check && pnpm -r lint && pnpm -r typecheck && pnpm test
   ```

   For search or connector changes, also run `pnpm search:eval` and `pnpm connector:validate`.

5. Update documentation when a contract, flow or configuration changes (including `.env.example`).
6. Open a pull request and fill in the template.

### Conventions

- TypeScript `strict`, no `any` without a justified `eslint-disable` comment.
- Code, identifiers, comments and commit messages are in English.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(gateway): …`, `fix(billing): …`, `docs: …`.
- Capability IDs are `<provider>.<group>.<action>` in snake_case, for example `coingecko.price.simple`.
- New architecture decisions get an ADR in `docs/adr/NNNN-title.md`.

### Adding a connector

Connectors are declarative: a `connectors/<name>/manifest.yaml` file, with no provider-specific code in the gateway. Start from an existing manifest and the spec in [docs/connector-manifest.md](docs/connector-manifest.md), then run `pnpm connector:validate`. If a manifest cannot describe what you need, propose an extension of the schema in `packages/connector-sdk` instead.

Only add sources whose terms allow this use. Paid connectors are never published without `legal.resale_approved: true`, which requires written approval from the provider.

## Contributor license terms

onemcp is published under the [PolyForm Noncommercial License 1.0.0](LICENSE), and Forge3 spółka z ograniczoną odpowiedzialnością ("Forge3") also offers it under commercial licenses. For that to work, Forge3 needs the right to license contributions on both kinds of terms.

**By submitting a contribution (a pull request, patch or any other material) to this repository, you agree that:**

1. You grant Forge3 and recipients of software distributed by Forge3 a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare derivative works of, publicly display, publicly perform, sublicense and distribute your contribution and derivative works, under any license terms, including the PolyForm Noncommercial License and commercial licenses.
2. You grant the same parties a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable patent license for your contribution, on the same terms as in point 1, for patent claims you can license that are necessarily infringed by your contribution alone or by its combination with the project.
3. The contribution is your original work, or you have the right to submit it under these terms. If your employer has rights to your work, you have their permission or they have waived those rights.
4. You keep the copyright in your contribution. You are not obliged to provide support for it.

Confirm this by checking the box in the pull request template. Pull requests without the confirmation cannot be merged.

## Code of Conduct

Everyone taking part in this project is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
