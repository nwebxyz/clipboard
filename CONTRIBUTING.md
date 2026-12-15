# Contributing to clipboard.now

Thanks for your interest! The repository is private while the foundation is built. **External contributions
open when the repository goes public**, together with the license announcement. Until then, this guide is for
the core team.

## Setup

Requirements: Node 26+ (see `.nvmrc`), Docker, and any `yarn` binary (Yarn 4 is stored in the repo). Node 26
ships without Yarn or corepack: install one with `npm install -g yarn`, or use `npx yarn …`.

```sh
yarn install
yarn codegen
docker compose up -d     # Redis (add --profile postgres for login, --profile s3 for S3 storage)
cp .env.sample .env
```

Before pushing, run what CI runs:

```sh
.ci/scripts/check.sh
```

## How we work

- Read the root [`CLAUDE.md`](CLAUDE.md) and the `CLAUDE.md` of the component you change. They hold the rules
  (they're written for AI assistants and humans alike).
- **Contracts first:** change `packages/proto`, run `yarn codegen`, then the code. `buf lint` and
  `buf breaking` run in CI.
- Code is formatted by Prettier and linted by ESLint (`yarn format`, `yarn lint`).
- Tests: Vitest. Protocol and crypto changes need tests; crypto changes also need test vectors and a second
  reviewer.
- Commits: short imperative subject with a type prefix (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`).
- One topic per pull request. Update the docs in the same PR when behavior or config changes.

## Security

Never open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).
