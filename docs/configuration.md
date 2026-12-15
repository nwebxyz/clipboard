# Configuration

All configuration is through environment variables. [`.env.sample`](../.env.sample) lists every key with the
open-source defaults. Validation and defaults live in [`@clipboard/config`](../packages/config/CLAUDE.md).

## Tiers and limits

| Tier         | Max item size | Devices per clipboard | Clipboards at once |
| ------------ | ------------- | --------------------- | ------------------ |
| Anonymous    | 10 MB         | 3                     | 1                  |
| Free         | 100 MB        | 10                    | 10                 |
| Paid (later) | 10 GB         | 1000                  | 100                |

That table holds the **suggested hosted values**. **Open-source defaults:** items of up to 10 GB (the largest item),
and no limit on devices per clipboard or clipboards at once, except that anonymous users are in one clipboard at a
time (a product rule, not a capacity limit).

- **Max item size** applies to every item, including items for devices on the same network, because every item is
  uploaded. It uses the tier of the device that uploads the item. The largest item is 10 GB: the API refuses a
  larger `LIMIT_<TIER>_MAX_ITEM_SIZE` at startup, and operators can set lower values per tier.
- **Devices per clipboard** is how many members can be in one clipboard. Every member counts, including the
  account's other devices; only the owner device doesn't. It uses the owner's tier.
- **Clipboards at once** is how many clipboards one user is in at the same time, as owner or member. A clipboard
  several of the user's devices are in counts once. For anonymous users the tab enforces it.
- Items are kept until their clipboard closes. See [when a clipboard closes](transfer-protocol.md#when-a-clipboard-closes).

When a clipboard closes, or its owner replaces its code, the code isn't given to another clipboard for
`CLIPBOARD_CODE_COOLDOWN`. Anyone who uses it in that time is told the clipboard has closed. See
[the clipboard code](transfer-protocol.md#the-clipboard-code).

A user's tier comes from the `tier` field on their user record, written by an external payments system that
isn't part of this repo. New users get `DEFAULT_TIER`. With login off, everyone is anonymous.

## API (`services/api`)

| Variable                    | Default                               | Description                                                                                                                                                      |
| --------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                      | `8080`                                | HTTP port                                                                                                                                                        |
| `CORS_ORIGINS`              | `http://localhost:5173`               | Comma-separated web origins allowed to call the API                                                                                                              |
| `REDIS_URL`                 | `redis://localhost:6379`              | Redis connection                                                                                                                                                 |
| `MONGODB_URI`               | `mongodb://localhost:27017/clipboard` | MongoDB connection                                                                                                                                               |
| `STORAGE_DRIVER`            | `disk`                                | `disk` or `s3`                                                                                                                                                   |
| `STORAGE_DISK_PATH`         | `./data/blobs`                        | Blob directory when `disk`                                                                                                                                       |
| `S3_ENDPOINT`               | —                                     | S3-compatible endpoint when `s3` (RustFS, R2, GCS interop, …)                                                                                                    |
| `S3_REGION`                 | —                                     |                                                                                                                                                                  |
| `S3_BUCKET`                 | —                                     |                                                                                                                                                                  |
| `S3_ACCESS_KEY_ID`          | —                                     |                                                                                                                                                                  |
| `S3_SECRET_ACCESS_KEY`      | —                                     |                                                                                                                                                                  |
| `AUTH_PROVIDER`             | `none`                                | `firebase` or `none`. `none` means anonymous-only                                                                                                                |
| `AUTH_VERIFIER`             | `firebase`                            | How a logged-in caller is verified: `firebase` (token checked by the API) or `gateway` ([details](../services/api/CLAUDE.md#authentication))                     |
| `AUTH_GATEWAY_HEADER`       | `X-Endpoint-API-UserInfo`             | With `gateway`: header carrying the verified token claims (base64url JSON)                                                                                       |
| `FIREBASE_PROJECT_ID`       | —                                     | Needed with the `firebase` verifier; if missing, the server falls back to `none` with a warning. With `gateway`, optional: when set, the token issuer is checked |
| `TRUSTED_IP_HEADER`         | —                                     | Header with the real client IP behind a trusted proxy (e.g. `CF-Connecting-IP`)                                                                                  |
| `BLOCKED_IPS`               | —                                     | Comma-separated IPs and CIDR ranges refused on every call, logged in or not ([operator switches](security.md#operator-switches))                                 |
| `ANONYMOUS_CREATE_DISABLED` | `false`                               | `true`: anonymous callers can't start clipboards or add items and are asked to log in ([operator switches](security.md#operator-switches))                       |

## Tiers and limits (`packages/config`)

Sizes are a number of bytes or a value with a unit (`10MB`, `100MB`, `10GB`), or `unlimited` (for an item size: up
to 10 GB). Device counts are a number or `unlimited`. Durations are values such as `10m`, `1h`, `24h` or `7d`.

| Variable                                | Open-source default | Suggested hosted value |
| --------------------------------------- | ------------------- | ---------------------- |
| `DEFAULT_TIER`                          | `free`              | `free`                 |
| `LIMIT_ANONYMOUS_MAX_ITEM_SIZE`         | `10GB`              | `10MB`                 |
| `LIMIT_ANONYMOUS_CLIPBOARD_MAX_DEVICES` | `unlimited`         | `3`                    |
| `LIMIT_ANONYMOUS_MAX_CLIPBOARDS`        | `1`                 | `1`                    |
| `LIMIT_FREE_MAX_ITEM_SIZE`              | `10GB`              | `100MB`                |
| `LIMIT_FREE_CLIPBOARD_MAX_DEVICES`      | `unlimited`         | `10`                   |
| `LIMIT_FREE_MAX_CLIPBOARDS`             | `unlimited`         | `10`                   |
| `LIMIT_PAID_MAX_ITEM_SIZE`              | `10GB`              | `10GB`                 |
| `LIMIT_PAID_CLIPBOARD_MAX_DEVICES`      | `unlimited`         | `1000`                 |
| `LIMIT_PAID_MAX_CLIPBOARDS`             | `unlimited`         | `100`                  |
| `CLIPBOARD_IDLE_TTL`                    | `10m`               | `10m`                  |
| `CLIPBOARD_MAX_LIFETIME`                | `24h`               | `24h`                  |
| `ITEM_STORAGE_GRACE`                    | `20m`               | `20m`                  |
| `CLIPBOARD_CODE_COOLDOWN`               | `7d`                | `7d`                   |

A clipboard closes after `CLIPBOARD_IDLE_TTL` with no activity (a device joining or an item being added), or after
`CLIPBOARD_MAX_LIFETIME` in total. The owner can extend an idle clipboard back to the full `CLIPBOARD_IDLE_TTL`.
When a clipboard closes, its blobs are deleted; as a safety net, each blob is stored with an expiry of its upload
time + `CLIPBOARD_MAX_LIFETIME` + `ITEM_STORAGE_GRACE`. See
[when a clipboard closes](transfer-protocol.md#when-a-clipboard-closes).

When a clipboard closes, or its owner replaces its code, the code isn't given to another clipboard for
`CLIPBOARD_CODE_COOLDOWN`. Anyone who uses it in that time is told the clipboard has closed. See
[the clipboard code](transfer-protocol.md#the-clipboard-code).

## Web app (`apps/web`, build time)

A build reads these from the environment and the repo-root `.env`. A Docker image build reads neither: pass
`VITE_API_URL` as a build argument (see [self-hosting](self-hosting.md)).

| Variable                    | Default                                | Description                                                                                                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | —                                      | The API the web app talks to: its URL (`https://api.example.com`), or a path on the web app's own origin (`/`, `/api`) that a reverse proxy sends to the API, so one build works behind any hostname. `mock`: the in-tab demo, with no API. Unset: the demo in `vite` dev; a build requires it |
| `VITE_GITHUB_URL`           | `https://github.com/nwebxyz/clipboard` | Source code link in the header and footer. Empty hides it                                                                                                                                                                                                                                      |
| `VITE_CONTACT_EMAIL`        | —                                      | The _Contact_ link in the header and footer is `mailto:` this address. Empty hides it                                                                                                                                                                                                          |
| `VITE_AUTH_PROVIDER`        | `none`                                 | `firebase` or `none`. Keep it the same as `AUTH_PROVIDER`. `firebase` has no effect yet: the web app runs anonymous-only and logs one warning                                                                                                                                                  |
| `VITE_FIREBASE_API_KEY`     | —                                      | Needed when `VITE_AUTH_PROVIDER=firebase` (as are the three below)                                                                                                                                                                                                                             |
| `VITE_FIREBASE_AUTH_DOMAIN` | —                                      |                                                                                                                                                                                                                                                                                                |
| `VITE_FIREBASE_PROJECT_ID`  | —                                      |                                                                                                                                                                                                                                                                                                |
| `VITE_FIREBASE_APP_ID`      | —                                      |                                                                                                                                                                                                                                                                                                |

## Running without login

Leave `AUTH_PROVIDER=none` and `VITE_AUTH_PROVIDER=none` (the defaults). Clipboards then work with "On this
network", the clipboard code, and the clipboard link or QR only. There's no "My devices", and the login button is hidden.
