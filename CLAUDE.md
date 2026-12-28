# clipboard.now

TypeScript monorepo for clipboard.now: end-to-end encrypted sending of files, text, secrets and clipboards
between devices, locally or remotely. It's **open source** under the [Apache License 2.0](LICENSE)
and the repo will be public (private for now), so everything committed here must be fit for the public.

## Layout

Every component has its own `CLAUDE.md`. Read the one for the component you're changing.

| Path                 | Package                | CLAUDE.md                                                    |
| -------------------- | ---------------------- | ------------------------------------------------------------ |
| `apps/web`           | `@clipboard/web`       | [apps/web/CLAUDE.md](apps/web/CLAUDE.md)                     |
| `apps/mobile`        | `@clipboard/mobile`    | [apps/mobile/CLAUDE.md](apps/mobile/CLAUDE.md)               |
| `services/api`       | `@clipboard/api`       | [services/api/CLAUDE.md](services/api/CLAUDE.md)             |
| `packages/proto`     | `@clipboard/proto`     | [packages/proto/CLAUDE.md](packages/proto/CLAUDE.md)         |
| `packages/proto-gen` | `@clipboard/proto-gen` | [packages/proto-gen/CLAUDE.md](packages/proto-gen/CLAUDE.md) |
| `packages/protocol`  | `@clipboard/protocol`  | [packages/protocol/CLAUDE.md](packages/protocol/CLAUDE.md)   |
| `packages/crypto`    | `@clipboard/crypto`    | [packages/crypto/CLAUDE.md](packages/crypto/CLAUDE.md)       |
| `packages/config`    | `@clipboard/config`    | [packages/config/CLAUDE.md](packages/config/CLAUDE.md)       |
| `.ci`                | —                      | [.ci/CLAUDE.md](.ci/CLAUDE.md)                               |

Project docs live in [`docs/`](docs). Clickable HTML mockups of the UI live in [`design/`](design). `docs/superpowers/` is local-only planning material: it's gitignored and
must never be committed.

## Commands

Yarn 4 workspaces + Turborepo. Yarn is stored in `.yarn/releases`, so any `yarn` binary works. Node 26 has no
Yarn or corepack built in: `npm install -g yarn` (any version) or `npx yarn …`.

```sh
yarn install
yarn codegen         # buf generate → packages/proto-gen/src/gen (Turbo also runs it before build/typecheck/test)
yarn build
yarn typecheck
yarn test
yarn lint            # ESLint, whole repo (runs at the root, not through Turbo)
yarn format          # Prettier, whole repo (yarn format:check in CI)
.ci/scripts/check.sh # everything CI runs, locally
```

## Pull requests

Open every pull request with the `create-pr` skill, [`.claude/skills/create-pr/SKILL.md`](.claude/skills/create-pr/SKILL.md).
It runs what CI runs, then sets the title (`[CB-123] …` for a ticket). For a UI change it takes desktop and mobile
screenshots and attaches them with `gh pr create --attach`. Follow it even when it isn't offered as a skill: a
session started outside this folder doesn't load the repo's skills, so read the file and follow its steps.

## Stack

- Node **26+**, TypeScript (strict, `tsconfig.base.json`), ESM. Relative imports leave the extension out
  (`'../transport'`, not `'../transport.js'`): TypeScript resolves them like a bundler (`moduleResolution: Bundler`),
  and so do Vite and Vitest. ESLint enforces it (`yarn lint:fix` removes them). Code that Node runs directly
  (`scripts/`, `.js`/`.mjs` files) keeps the extension.
- Web: React + Vite. Mobile: React Native + Expo. Backend: ConnectRPC (`@connectrpc/connect-node`).
- Contracts: Protobuf 3 + buf + `protoc-gen-es` v2. Redis, PostgreSQL (default) or MongoDB, S3-compatible
  object storage.
- Login: Firebase (optional): `AUTH_PROVIDER=firebase|none` for the API, `VITE_AUTH_PROVIDER` for the web app.
  With login off, the app is anonymous-only. The web app reads all its configuration from `VITE_*` env vars;
  there is no config endpoint.

## Rules for every change

1. **End-to-end encryption is the product.** Plaintext content and keys never reach the server, logs or
   storage. Every item gets its own key, wrapped only to the devices meant to read it. Clipboard keys live in tab
   memory only.
2. **Contracts first.** Every RPC, every database record and every Redis value is a Protobuf message in
   `packages/proto` (plain counters and ID indexes excepted, see its rule 8). Follow [its rules](packages/proto/CLAUDE.md). Never hand-edit generated code.
3. **Config, not constants.** Sizes, lifetimes and TTLs come from `@clipboard/config`, never literals.
4. **Self-hostable.** Nothing may require Firebase, a specific cloud or Cloudflare to run. Every external
   dependency sits behind an interface with a self-hostable option.
5. **Nothing internal.** No secrets, internal hostnames, internal infrastructure code or internal service names.
   Hosted deployment config lives outside this repo. The one exception is the `deploy-dev` job in
   `.github/workflows/image.yml`, which gets every name from repository secrets and prints none. There's no
   automated check for this; authors and reviewers own it.
6. **Every new app, service or package ships a `CLAUDE.md`** (purpose, owns, must not, may depend on,
   commands, env vars, conventions) and a short README, and gets a row in the table above.
7. Workspace packages use the `@clipboard/*` scope and stay `"private": true`.
8. UI text uses sentence case. Users share through **clipboards** (never "sessions"); the device groups on the
   home page are "My devices" and "On this network".
9. New env vars go in `.env.sample` and [`docs/configuration.md`](docs/configuration.md) in the same change.
10. **Apache 2.0, the whole repo.** Every `package.json` says `"license": "Apache-2.0"`. Never add code, assets or
    dependencies under a license that's incompatible with Apache 2.0 (GPL, AGPL, SSPL, non-commercial…). The
    clipboard.now name and logo aren't covered by the license ([TRADEMARKS.md](TRADEMARKS.md)).
11. **Anonymous use stays cheap and bounded.** Anyone can make unlimited anonymous devices, and the API can protect
    itself far less against them than against logged-in users. Pick the design that stores, streams and connects
    the least per anonymous caller: nothing stored per device secret, one stream per tab, no new record or
    connection when an existing one can carry it. Everything an anonymous call can create is capped per stream or
    per public IP (never per device) and expires; anonymous calls never touch the database. A design doc that adds
    something an anonymous caller can create says what bounds it (see the flood tables in
    [docs/devices.md](docs/devices.md) and [docs/clipboards.md](docs/clipboards.md)).
12. **Every text is translated.** Any text a person can see or hear in an app (web or mobile), a server error
    included, comes from the language files, in every language the app has, in the same change. Never hard-code
    one in a component, and never show the API's own text: the app has words of its own for each error code. How to
    do it on the web: [apps/web/CLAUDE.md](apps/web/CLAUDE.md#languages).
