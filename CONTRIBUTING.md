# Contributing to clipboard.now

Thanks for your interest! The repository is private while the foundation is built. **External contributions
open when the repository goes public.** Until then, this guide is for the core team.

## Setup

Requirements: Node 26+ (see `.nvmrc`), Docker, and any `yarn` binary (Yarn 4 is stored in the repo). Node 26
ships without Yarn or corepack: install one with `npm install -g yarn`, or use `npx yarn …`.

```sh
yarn install
yarn codegen
docker compose up -d     # Redis (add --profile postgres for login)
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
- Every text a person can see comes from the language files, in every language
  ([how](apps/web/CLAUDE.md#languages)). AI translations are fine; say so in the pull request.
- One topic per pull request. Update the docs in the same PR when behavior or config changes.

## License

Clipboard is licensed under the [Apache License 2.0](LICENSE). By contributing, you agree that your contributions
are licensed under it too (section 5 of the license). Only add code or assets whose license is compatible with
Apache 2.0: no GPL, AGPL or other copyleft code.

## Security

Never open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).
