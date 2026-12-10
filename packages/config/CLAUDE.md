# @clipboard/config — limits, tiers and feature flags

> Status: planned. This file defines the package; code arrives with the first feature that needs a limit.

## Purpose

One typed place for every configurable value in clipboard.now: tier limits, clipboard timing and
feature flags like login on/off. Everything comes from environment variables: the API reads its own, and the
web app gets its public settings from `VITE_*` variables at build time (there's no config endpoint).

**Rule:** feature code reads limits only from here. A size, lifetime or TTL written as a literal anywhere else
is a bug.

## Owns

- The config schema (validated at startup; a bad value fails fast with a clear message).
- Defaults for the open-source build.
- The tier table and how a tier maps to limits.

## Tiers

| Tier         | Max item size | Devices per clipboard | Clipboards at once |
| ------------ | ------------- | --------------------- | ------------------ |
| Anonymous    | 10 MB         | 3                     | 1                  |
| Free         | 100 MB        | 10                    | 10                 |
| Paid (later) | 1 TB          | 1000                  | 100                |

These are the **suggested values for the hosted clipboard.now**, set there through env vars
(`LIMIT_<TIER>_MAX_ITEM_SIZE`, `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`, `LIMIT_<TIER>_MAX_CLIPBOARDS`).

**Open-source defaults:** everything **unlimited**, except `LIMIT_ANONYMOUS_MAX_CLIPBOARDS=1` (anonymous users
are in one clipboard at a time; a product rule, not a capacity limit). Self-hosters change them through env vars.

- Max item size applies to every item (every item is uploaded) and uses the uploader's tier.
- Devices per clipboard counts members, not the owner or the owner's own devices, and uses the owner's tier.
- Clipboards at once counts distinct clipboards a user is in, as owner or member.

## Where a user's tier comes from

- A `tier` field on the MongoDB user document. An external payments system (not part of this repo) writes it.
- New users get `DEFAULT_TIER` (default `free`).
- With login disabled, everyone is `anonymous`.

## Clipboards

| Variable                  | Default | Meaning                                                                                   |
| ------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `CLIPBOARD_IDLE_TTL`      | `10m`   | A clipboard closes this long after the last activity (a join or an item), or an extension |
| `CLIPBOARD_MAX_LIFETIME`  | `24h`   | A clipboard closes this long after it opened, even if it's busy                           |
| `ITEM_STORAGE_GRACE`      | `20m`   | Safety-net blob expiry: upload time + `CLIPBOARD_MAX_LIFETIME` + this                     |
| `CLIPBOARD_CODE_COOLDOWN` | `7d`    | A closed or replaced clipboard code isn't given to another clipboard for this long        |

`CLIPBOARD_MAX_LIFETIME` must be at least `CLIPBOARD_IDLE_TTL`; startup fails otherwise.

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
- With `none`: anonymous-only mode — no "My devices"; "On this network", clipboard codes and links only.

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
