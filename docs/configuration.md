# Configuration

All configuration is through environment variables. [`.env.sample`](../.env.sample) lists every key with the
open-source defaults. Validation and defaults live in [`@clipboard/config`](../packages/config/CLAUDE.md).

## Tiers and limits

| Tier         | Local transfer | Remote transfer max | Stored item lifetime                |
| ------------ | -------------- | ------------------- | ----------------------------------- |
| Anonymous    | unlimited      | 10 MB               | deleted on download, at most 1 hour |
| Free         | unlimited      | 100 MB              | 2 hours                             |
| Paid (later) | unlimited      | 1 TB                | 2 days                              |

That table holds the **suggested hosted values**. **Open-source defaults:** all sizes unlimited; lifetime 2 days
(anonymous: on download, at most 1 hour). Local transfers are never limited, because their data never reaches
the server.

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

Sizes are a number of bytes or a value with a unit (`10MB`, `100MB`, `1TB`), or `unlimited`. Lifetimes are durations such as `1h` or `2d`.

| Variable                          | Open-source default | Suggested hosted value |
| --------------------------------- | ------------------- | ---------------------- |
| `DEFAULT_TIER`                    | `free`              | `free`                 |
| `LIMIT_ANONYMOUS_REMOTE_MAX_SIZE` | `unlimited`         | `10MB`                 |
| `LIMIT_ANONYMOUS_LIFETIME`        | `1h`                | `1h`                   |
| `LIMIT_FREE_REMOTE_MAX_SIZE`      | `unlimited`         | `100MB`                |
| `LIMIT_FREE_LIFETIME`             | `2d`                | `2h`                   |
| `LIMIT_PAID_REMOTE_MAX_SIZE`      | `unlimited`         | `1TB`                  |
| `LIMIT_PAID_LIFETIME`             | `2d`                | `2d`                   |
| `PAIRING_CODE_TTL`                | `10m`               | `10m`                  |
| `SESSION_IDLE_TTL`                | `10m`               | `10m`                  |
| `SESSION_MAX_LIFETIME`            | `24h`               | `24h`                  |

`PAIRING_CODE_TTL` is how long an unused code or QR stays valid. Once a session is open, it ends after
`SESSION_IDLE_TTL` without a transfer starting or finishing, or after `SESSION_MAX_LIFETIME` in total. See
[sessions](transfer-protocol.md#session-end).

## Web app (`apps/web`, build time)

| Variable                    | Default                 | Description                                                                                    |
| --------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | `http://localhost:8080` | API base URL                                                                                   |
| `VITE_AUTH_PROVIDER`        | `none`                  | `firebase` or `none`. Shows or hides login in the web app. Keep it the same as `AUTH_PROVIDER` |
| `VITE_FIREBASE_API_KEY`     | —                       | Needed when `VITE_AUTH_PROVIDER=firebase` (as are the three below)                             |
| `VITE_FIREBASE_AUTH_DOMAIN` | —                       |                                                                                                |
| `VITE_FIREBASE_PROJECT_ID`  | —                       |                                                                                                |
| `VITE_FIREBASE_APP_ID`      | —                       |                                                                                                |

## Running without login

Leave `AUTH_PROVIDER=none` and `VITE_AUTH_PROVIDER=none` (the defaults). The app then supports local and code/QR transfers only. There's no
"My devices" and no cloud drop, and the login button is hidden.
