# @clipboard/config — limits, tiers and feature flags

> Status: built. Typed defaults (the tier table and the clipboard, item, presence and device limits), the browser's
> values, the contracts' bounds, and the API's env schema (`loadServerConfig` in `src/env/`), which validates the env
> vars and applies the open-source defaults.

## Purpose

One typed place for every configurable value in clipboard.now: tier limits, clipboard timing and
feature flags like login on/off. Everything configurable comes from environment variables: the API reads its own,
and the web app gets its public settings from `VITE_*` variables at build time (there's no config endpoint).

**Rule:** feature code reads limits only from here. A size, lifetime or TTL written as a literal anywhere else
is a bug.

## Owns

- The API's env schema, `loadServerConfig(env)`: every variable in [`docs/configuration.md`](../../docs/configuration.md),
  validated at startup. A bad value fails fast with a `ConfigError` naming every bad variable, never its value.
- Defaults for the open-source build: the env schema's, written as the docs write them (`'10m'`, `'600/1m'`). The tier
  defaults are items of up to 10 GB, unlimited devices per clipboard, and unlimited clipboards at once except one for
  anonymous users; the registered-device defaults are 10 per free account and unlimited per paid one.
- The tier table and how a tier maps to limits.
- Typed defaults (built): the values of the docs' tables, durations in milliseconds and sizes in bytes (powers of
  1024). Where the open-source default and the suggested hosted value differ, the code has the suggested hosted
  value under a `SUGGESTED_HOSTED_` name (`SUGGESTED_HOSTED_TIER_LIMITS`, `SUGGESTED_HOSTED_MAX_DEVICES`), which
  the mock API uses.
- [The browser's values](#browser-values) (built).
- [The contracts' bounds](#contract-bounds) (built).

## Tiers

| Tier         | Max item size | Devices per clipboard | Clipboards at once |
| ------------ | ------------- | --------------------- | ------------------ |
| Anonymous    | 10 MB         | 3                     | 1                  |
| Free         | 100 MB        | 10                    | 10                 |
| Paid (later) | 10 GB         | 1000                  | 100                |

These are the **suggested values for the hosted clipboard.now**, set there through env vars
(`LIMIT_<TIER>_MAX_ITEM_SIZE`, `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`, `LIMIT_<TIER>_MAX_CLIPBOARDS`).

**Open-source defaults:** items of up to 10 GB (`LIMIT_<TIER>_MAX_ITEM_SIZE=10GB`, the largest item), and everything
else **unlimited**, except `LIMIT_ANONYMOUS_MAX_CLIPBOARDS=1` (anonymous users are in one clipboard at a time; a
product rule, not a capacity limit) and `LIMIT_FREE_MAX_DEVICES=10` (registered devices per free account). Self-hosters
change them through env vars.

- Max item size applies to every item (every item is uploaded) and uses the uploader's tier. The largest item is
  10 GB: the API refuses a larger `LIMIT_<TIER>_MAX_ITEM_SIZE` at startup, and operators can set lower values per
  tier.
- Devices per clipboard counts members, not the owner or the owner's own devices, and uses the owner's tier.
- Clipboards at once counts distinct clipboards a user is in, as owner or member.

## Where a user's tier comes from

- A `tier` field on the user's database record. An external payments system (not part of this repo) writes it.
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

## Browser values

Not limits the API sets and not env vars: how the web app itself behaves. Until the stream's `Limits` event
arrives, the web app also uses `PRESENCE_TTL`'s default; after it, the presence TTL the event carries.

| Value                                  | Default                   | Meaning                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RECONNECT_BACKOFF`                    | 1, 2, 4, 8, 16, then 30 s | The wait before a stream reconnect once an attempt has failed, by failed attempts in a row (a stream that stayed open at least one heartbeat interval, `PRESENCE_TTL / 3`, is reopened at once; one that ended sooner counts as a failed attempt), and before a dropped upload or download call goes again, by drops in a row |
| `STREAM_OPEN_WAIT`                     | 10 s                      | A call that names the stream waits this long for it to open                                                                                                                                                                                                                                                                   |
| `CREATE_WAIT`                          | 10 s                      | A reconnect waits this long for `CreateClipboard` calls still on their way                                                                                                                                                                                                                                                    |
| `ITEM_REBUILD_WAIT`                    | 10 s                      | After a reconnect, items the stream hasn't sent again by then are gone                                                                                                                                                                                                                                                        |
| `CALL_WAIT`                            | 30 s                      | A request/response call waits this long for its answer; one that gets none fails as a dropped connection does. Not for the stream (it has its own watchdog) or `CompleteItem` (the API's check of a large item can take longer)                                                                                               |
| `PART_UPLOADS_AT_ONCE`, `PART_RETRIES` | 4, 3                      | Part uploads at once, and how often a failed one is sent again (a dropped connection isn't counted)                                                                                                                                                                                                                           |
| `COMPLETE_ITEM_RETRIES`                | 3                         | How often `CompleteItem` is sent again after an `unavailable` answer, or a `missing_parts` list that is empty or names a part the item doesn't have (a dropped connection isn't counted)                                                                                                                                      |
| `PART_SIZE_ACCEPTED_MAX`               | 16 MiB                    | The largest part a `CreateItem` answer may have (`ITEM_PART_SIZE_MAX`)                                                                                                                                                                                                                                                        |
| `ITEM_MAX_PARTS`                       | 2,048                     | The most parts a `CreateItem` answer may have (10 GB in 5 MiB parts)                                                                                                                                                                                                                                                          |
| `PROGRESS_INTERVAL`                    | 1 s                       | Upload progress goes to the API at most this often                                                                                                                                                                                                                                                                            |
| `UPLOAD_URL_MARGIN`                    | 30 s                      | An upload URL this close to its expiry is signed again first                                                                                                                                                                                                                                                                  |
| `DOWNLOAD_IN_MEMORY_MAX`               | 100 MB                    | The largest download kept in memory; a larger one streams to disk                                                                                                                                                                                                                                                             |
| `CLOSING_SOON`                         | 2 min                     | A clipboard card says "Closing soon" once it has this long left                                                                                                                                                                                                                                                               |
| `UPLOADED_CHECK_SHOWN`                 | 2 s                       | An own upload that finished shows a check this long, then _Delete_                                                                                                                                                                                                                                                            |

## Contract bounds

Not env vars either: the most a contract field may hold, as the `.proto` comments in
[`packages/proto`](../proto/CLAUDE.md) give them. The API refuses more, and the web app and its mock read them from
here. Changing one changes the contract.

| Value                                              | Default   | Meaning                                                                                                    |
| -------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| `UPLOAD_URLS_PER_CALL_MAX`                         | 100       | Upload URLs a `GetUploadUrls` call asks for, and a `CreateItem` or `GetUploadUrls` answer holds, at most   |
| `WRAPPED_KEY_MAX_SIZE`                             | 128 bytes | A wrapped content key (`CreateItem`, `AddItemKeys`)                                                        |
| `SIGNATURE_MAX_SIZE`                               | 128 bytes | A signature on a clipboard key (`CreateClipboard`'s `owner_key_signature`, `RevealJoin`'s `key_signature`) |
| `DEVICE_NAME_MIN_LENGTH`, `DEVICE_NAME_MAX_LENGTH` | 1, 64     | Characters in a device name (`DeviceInfo.name`), after trimming                                            |

Lengths the crypto algorithms fix (32-byte keys) aren't bounds a contract chooses, so they aren't here.

## API values

Not env vars: fixed values of the API itself (`src/api.ts`).

| Value                      | Default | Meaning                                                                                                             |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `REQUEST_MAX_SIZE`         | 1 MiB   | The largest request body the API reads, after decompression                                                         |
| `CORS_PREFLIGHT_MAX_AGE`   | 2 h     | How long a browser may cache the API's CORS preflight                                                               |
| `STREAM_EVENT_INTERVAL`    | 1 s     | A stream sends at most one presence event, one event per clipboard and one per item this often                      |
| `STREAM_CLEANUP_WAIT`      | 5 s     | At shutdown, how long the API waits for open streams to clean up                                                    |
| `CLIPBOARD_SWEEP_INTERVAL` | 5 s     | How often each instance's close sweep closes the clipboards that are due and ends invites whose device went offline |

## Login

- `AUTH_PROVIDER=firebase | none` (default `none`).
- `firebase` needs `FIREBASE_PROJECT_ID` (server, unless `AUTH_VERIFIER=gateway`) and the `VITE_FIREBASE_*` values (web). If they're missing,
  the server logs a warning and runs as `none`.
- `AUTH_VERIFIER=firebase | gateway` (default `firebase`): the API checks the Firebase ID token itself, or
  trusts verified claims an API gateway forwards in `AUTH_GATEWAY_HEADER` (default `X-Endpoint-API-UserInfo`).
  `gateway` doesn't need `FIREBASE_PROJECT_ID`. Details in
  [services/api/CLAUDE.md](../../services/api/CLAUDE.md#authentication).
- The web app has its own flag, `VITE_AUTH_PROVIDER=firebase | none`, set at build time. Set it to the same
  value as the API's `AUTH_PROVIDER`. Its ways to log in come from `VITE_LOGIN_PROVIDERS` (default `google`).
- With `none`: anonymous-only mode — no "My devices"; "On this network", clipboard codes and links only.

## Must not

- Read the environment itself. The API passes its env in (`process.env`); config never reads `process`. It does
  read the API's credentials and connection URLs (`S3_SECRET_ACCESS_KEY`, `POSTGRES_URL`, `MONGODB_URI`,
  `REDIS_URL`) to validate them, but never logs one or puts its value in an error message.
- Contain plan or payment logic. This repo only reads a tier.

## May depend on

A small schema-validation library (e.g. `zod`). Nothing from the apps or services.

## Commands

```sh
yarn workspace @clipboard/config test
yarn workspace @clipboard/config typecheck
```

## Conventions

- Every key is documented in [`docs/configuration.md`](../../docs/configuration.md) and listed in
  [`.env.sample`](../../.env.sample) in the same PR that adds it.
- Unlimited is the explicit value `unlimited`, never a missing variable, and only the `LIMIT_<TIER>_*` variables
  accept it (for an item size it means 10 GB). Abuse limits always have a number.
- An empty value counts as unset, so `.env.sample` loads as it is; a test checks that, and that it lists every
  variable the schema reads.
- Env vars the schema reads go in `src/env/server.ts`; the value formats (`parseSize`, `parseDuration`, `parseRate`)
  in `src/env/formats.ts`. Both are exported from `@clipboard/config/server` only, never from the main entry: the web
  and mobile apps bundle the main entry, and the schema would bring zod along. A test checks it.
