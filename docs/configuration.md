# Configuration

All configuration is through environment variables. [`.env.sample`](../.env.sample) lists every key with the
open-source defaults. Validation and defaults live in [`@clipboard/config`](../packages/config/CLAUDE.md).

## Tiers and limits

| Tier         | Max item size | Devices per session |
| ------------ | ------------- | ------------------- |
| Anonymous    | 10 MB         | 3                   |
| Free         | 100 MB        | 10                  |
| Paid (later) | 1 TB          | 1000                |

That table holds the **suggested hosted values**. **Open-source defaults:** all unlimited.

- **Max item size** applies to every item, including items for devices on the same network, because every item is
  uploaded. It uses the tier of the device that uploads the item.
- **Devices per session** is how many receivers can be in one session, not counting the sender. It uses the
  sender's tier.
- Items are kept until their session ends. See [session end](transfer-protocol.md#session-end).

A user's tier comes from the `tier` field on their user record, written by an external payments system that
isn't part of this repo. New users get `DEFAULT_TIER`. With login off, everyone is anonymous.

## API (`services/api`)

| Variable               | Default                               | Description                                                                                                                                                      |
| ---------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                 | `8080`                                | HTTP port                                                                                                                                                        |
| `CORS_ORIGINS`         | `http://localhost:5173`               | Comma-separated web origins allowed to call the API                                                                                                              |
| `REDIS_URL`            | `redis://localhost:6379`              | Redis connection                                                                                                                                                 |
| `MONGODB_URI`          | `mongodb://localhost:27017/clipboard` | MongoDB connection                                                                                                                                               |
| `STORAGE_DRIVER`       | `disk`                                | `disk` or `s3`                                                                                                                                                   |
| `STORAGE_DISK_PATH`    | `./data/blobs`                        | Blob directory when `disk`                                                                                                                                       |
| `S3_ENDPOINT`          | —                                     | S3-compatible endpoint when `s3` (RustFS, R2, GCS interop, …)                                                                                                    |
| `S3_REGION`            | —                                     |                                                                                                                                                                  |
| `S3_BUCKET`            | —                                     |                                                                                                                                                                  |
| `S3_ACCESS_KEY_ID`     | —                                     |                                                                                                                                                                  |
| `S3_SECRET_ACCESS_KEY` | —                                     |                                                                                                                                                                  |
| `AUTH_PROVIDER`        | `none`                                | `firebase` or `none`. `none` means anonymous-only                                                                                                                |
| `AUTH_VERIFIER`        | `firebase`                            | How a logged-in caller is verified: `firebase` (token checked by the API) or `gateway` ([details](../services/api/CLAUDE.md#authentication))                     |
| `AUTH_GATEWAY_HEADER`  | `X-Endpoint-API-UserInfo`             | With `gateway`: header carrying the verified token claims (base64url JSON)                                                                                       |
| `FIREBASE_PROJECT_ID`  | —                                     | Needed with the `firebase` verifier; if missing, the server falls back to `none` with a warning. With `gateway`, optional: when set, the token issuer is checked |
| `TRUSTED_IP_HEADER`    | —                                     | Header with the real client IP behind a trusted proxy (e.g. `CF-Connecting-IP`)                                                                                  |

## Tiers and limits (`packages/config`)

Sizes are a number of bytes or a value with a unit (`10MB`, `100MB`, `1TB`), or `unlimited`. Device counts are a
number or `unlimited`. Durations are values such as `10m`, `1h` or `24h`.

| Variable                              | Open-source default | Suggested hosted value |
| ------------------------------------- | ------------------- | ---------------------- |
| `DEFAULT_TIER`                        | `free`              | `free`                 |
| `LIMIT_ANONYMOUS_MAX_ITEM_SIZE`       | `unlimited`         | `10MB`                 |
| `LIMIT_ANONYMOUS_SESSION_MAX_DEVICES` | `unlimited`         | `3`                    |
| `LIMIT_FREE_MAX_ITEM_SIZE`            | `unlimited`         | `100MB`                |
| `LIMIT_FREE_SESSION_MAX_DEVICES`      | `unlimited`         | `10`                   |
| `LIMIT_PAID_MAX_ITEM_SIZE`            | `unlimited`         | `1TB`                  |
| `LIMIT_PAID_SESSION_MAX_DEVICES`      | `unlimited`         | `1000`                 |
| `SESSION_IDLE_TTL`                    | `10m`               | `10m`                  |
| `SESSION_MAX_LIFETIME`                | `24h`               | `24h`                  |
| `ITEM_STORAGE_GRACE`                  | `20m`               | `20m`                  |

A session ends after `SESSION_IDLE_TTL` with no activity (a device joining or an item being added), or after
`SESSION_MAX_LIFETIME` in total. The sender can extend an idle session back to the full `SESSION_IDLE_TTL`. When a
session ends, its blobs are deleted; as a safety net, each blob is stored with an expiry of its upload time +
`SESSION_MAX_LIFETIME` + `ITEM_STORAGE_GRACE`. See [session end](transfer-protocol.md#session-end).

## Web app (`apps/web`, build time)

| Variable                    | Default                                | Description                                                                                    |
| --------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | `http://localhost:8080`                | API base URL                                                                                   |
| `VITE_GITHUB_URL`           | `https://github.com/nwebxyz/clipboard` | Source code link in the header and footer. Empty hides it                                      |
| `VITE_AUTH_PROVIDER`        | `none`                                 | `firebase` or `none`. Shows or hides login in the web app. Keep it the same as `AUTH_PROVIDER` |
| `VITE_FIREBASE_API_KEY`     | —                                      | Needed when `VITE_AUTH_PROVIDER=firebase` (as are the three below)                             |
| `VITE_FIREBASE_AUTH_DOMAIN` | —                                      |                                                                                                |
| `VITE_FIREBASE_PROJECT_ID`  | —                                      |                                                                                                |
| `VITE_FIREBASE_APP_ID`      | —                                      |                                                                                                |

## Running without login

Leave `AUTH_PROVIDER=none` and `VITE_AUTH_PROVIDER=none` (the defaults). Sessions then work with "On this
network" and the session link or QR only. There's no "My devices", and the login button is hidden.
