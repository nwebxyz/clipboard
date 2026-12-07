# @clipboard/config — limits, tiers and feature flags

> Status: planned. This file defines the package; code arrives with the first feature that needs a limit.

## Purpose

One typed place for every configurable value in clipboard.now: tier limits, file lifetimes, pairing TTLs and
feature flags like login on/off. Everything comes from environment variables: the API reads its own, and the
web app gets its public settings from `VITE_*` variables at build time (there's no config endpoint).

**Rule:** feature code reads limits only from here. A size, lifetime or TTL written as a literal anywhere else
is a bug.

## Owns

- The config schema (validated at startup; a bad value fails fast with a clear message).
- Defaults for the open-source build.
- The tier table and how a tier maps to limits.

## Tiers

| Tier         | Local transfer | Remote transfer max | Stored item lifetime                |
| ------------ | -------------- | ------------------- | ----------------------------------- |
| Anonymous    | unlimited      | 10 MB               | deleted on download, at most 1 hour |
| Free         | unlimited      | 100 MB              | 2 hours                             |
| Paid (later) | unlimited      | 1 TB                | 2 days                              |

These are the **suggested values for the hosted clipboard.now**, set there through env vars.

**Open-source defaults:** all size limits are **unlimited**, and the stored item lifetime is **2 days**
(anonymous items: deleted on download, at most 1 hour). Self-hosters change them through env vars.

Local transfers are never limited: their data never touches the server.

## Where a user's tier comes from

- A `tier` field on the MongoDB user document. An external payments system (not part of this repo) writes it.
- New users get `DEFAULT_TIER` (default `free`).
- With login disabled, everyone is `anonymous`.

## Login

- `AUTH_PROVIDER=firebase | none` (default `none`).
- `firebase` needs `FIREBASE_PROJECT_ID` (server, unless `AUTH_VERIFIER=gateway`) and the `VITE_FIREBASE_*` values (web). If they're missing,
  the server logs a warning and runs as `none`.
- `AUTH_VERIFIER=firebase | gateway` (default `firebase`): the API checks the Firebase ID token itself, or
  trusts verified claims an API gateway forwards in `AUTH_GATEWAY_HEADER` (default `X-Endpoint-API-UserInfo`).
  `gateway` doesn't need `FIREBASE_PROJECT_ID`. Details in
  [services/api/CLAUDE.md](../../services/api/CLAUDE.md#authentication).
- The web app has its own flag, `VITE_AUTH_PROVIDER=firebase | none`, set at build time. Set it to the same
  value as the API's `AUTH_PROVIDER`.
- With `none`: anonymous-only mode — no "My devices", no cloud drop; local and code/QR transfers only.

## Must not

- Read secrets for other packages (credentials stay in the service that uses them).
- Contain plan or payment logic. This repo only reads a tier.

## May depend on

A small schema-validation library (e.g. `zod`). Nothing from the apps or services.

## Commands (planned)

```sh
yarn workspace @clipboard/config test
yarn workspace @clipboard/config typecheck
```

## Conventions

- Every key is documented in [`docs/configuration.md`](../../docs/configuration.md) and listed in
  [`.env.sample`](../../.env.sample) in the same PR that adds it.
- Unlimited is an explicit value (e.g. `unlimited` or `0` documented as unlimited), never a missing variable.
