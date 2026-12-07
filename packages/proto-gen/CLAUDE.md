# @clipboard/proto-gen — generated TypeScript contracts

## Purpose

TypeScript messages and service descriptors generated from [`@clipboard/proto`](../proto/CLAUDE.md) by
`protoc-gen-es` (v2). Used by `apps/web`, `apps/mobile`, `services/api` and the shared packages.

## Owns

- `src/gen/**` — generated, **gitignored**, never hand-edited.
- `src/index.ts` — the public entry point. It re-exports each generated `*_pb.js` module (none yet).

## Must not

- Contain hand-written logic. Helpers that work on messages go in `@clipboard/protocol`.
- Be edited to "fix" a contract. Change the `.proto`, then run `yarn codegen`.

## Commands

```sh
yarn codegen                                   # regenerate (Turbo also runs it before build/typecheck/test)
yarn workspace @clipboard/proto-gen typecheck
```

## Conventions

- When you add a `.proto` file, add a matching `export * from './gen/clipboard/<domain>/v1/<file>_pb.js';`
  to `src/index.ts`.
- Import from the package root, e.g. `import { DeviceSchema } from '@clipboard/proto-gen';`.
- Runtime dependency: `@bufbuild/protobuf` v2 (`create`, `toBinary`, `fromBinary`, `toJson`, …).
