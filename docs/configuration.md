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

| Variable                      | Default                                                   | Description                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                        | `8080`                                                    | HTTP port                                                                                                                                                                                                                 |
| `REQUEST_MAX_SIZE`            | `1MB`                                                     | The largest request body the API reads, after decompression. More than `ITEM_HEADER_MAX_SIZE`                                                                                                                             |
| `CORS_ORIGINS`                | `http://localhost:5173`                                   | Comma-separated web origins allowed to call the API                                                                                                                                                                       |
| `CORS_PREFLIGHT_MAX_AGE`      | `2h`                                                      | How long a browser may cache the answer to a CORS preflight                                                                                                                                                               |
| `REDIS_URL`                   | `redis://localhost:6379`                                  | Redis connection                                                                                                                                                                                                          |
| `DATABASE_DRIVER`             | `postgres`                                                | The database for signed-in users and their devices: `postgres` or `mongodb`. Not connected with login off                                                                                                                 |
| `POSTGRES_URL`                | `postgres://clipboard:clipboard@localhost:5432/clipboard` | PostgreSQL connection when `postgres`. The API creates its tables when it starts                                                                                                                                          |
| `MONGODB_URI`                 | `mongodb://localhost:27017/clipboard`                     | MongoDB connection when `mongodb`                                                                                                                                                                                         |
| `CACHE_REDIS_URL`             | —                                                         | A Redis for copies of database records, sparing the database a read on every signed-in call. Unset: no cache. It may be `REDIS_URL`'s server; every key expires. While it can't be reached, calls read the database       |
| `CACHE_USERS_ENABLED`         | `true`                                                    | With `CACHE_REDIS_URL`: keep each signed-in user's record, with its tier, in the cache for `CACHE_USERS_TTL`                                                                                                              |
| `CACHE_USERS_TTL`             | `5m`                                                      | How long a cached user is kept. A tier the payments system changes applies up to this long later                                                                                                                          |
| `CACHE_DEVICES_ENABLED`       | `true`                                                    | With `CACHE_REDIS_URL`: keep each registered device's record in the cache for `CACHE_DEVICES_TTL`, for the device check on every signed-in call                                                                           |
| `CACHE_DEVICES_TTL`           | `5m`                                                      | How long a cached device is kept. A change to a device through the API drops its copy at once                                                                                                                             |
| `STORAGE_DRIVER`              | `disk`                                                    | `disk`, `s3` or `gcs`. `disk` is one instance only                                                                                                                                                                        |
| `STORAGE_DISK_PATH`           | `./data/blobs`                                            | Blob directory when `disk`                                                                                                                                                                                                |
| `API_PUBLIC_URL`              | `http://localhost:<PORT>`                                 | With `disk`: the API's address as browsers reach it, for the [signed URLs](items.md#storage) it serves                                                                                                                    |
| `STORAGE_DISK_SIGNING_SECRET` | `"<random>"`                                              | With `disk`: signs those URLs. `"<random>"` isn't a secret: it means a new random one at each start. Any other value has at least 32 characters                                                                           |
| `S3_ENDPOINT`                 | —                                                         | S3-compatible endpoint when `s3` (RustFS, R2, GCS interop, …). The API and browsers must both reach it at this address                                                                                                    |
| `S3_REGION`                   | —                                                         | The bucket's region. May be left out with `S3_ENDPOINT` (`us-east-1` then signs the URLs) or when AWS's own settings name one (`AWS_REGION`, the AWS config file, or on EC2 the instance's region)                        |
| `S3_BUCKET`                   | —                                                         | The bucket ([setting one up](items.md#setting-up-a-bucket))                                                                                                                                                               |
| `S3_ACCESS_KEY_ID`            | —                                                         | The key pair. Set both or neither: with neither, the API looks where AWS's tools do (their environment variables, the machine's role)                                                                                     |
| `S3_SECRET_ACCESS_KEY`        | —                                                         | The other half of the pair                                                                                                                                                                                                |
| `GCS_BUCKET`                  | —                                                         | The bucket when `gcs`. Credentials come from Google's standard environment                                                                                                                                                |
| `AUTH_PROVIDER`               | `none`                                                    | `firebase` or `none`. `none` means anonymous-only                                                                                                                                                                         |
| `AUTH_VERIFIER`               | `firebase`                                                | How a logged-in caller is verified: `firebase` (token checked by the API) or `gateway` ([details](../services/api/CLAUDE.md#authentication))                                                                              |
| `AUTH_GATEWAY_HEADER`         | `X-Endpoint-API-UserInfo`                                 | With `gateway`: header carrying the verified token claims (base64url JSON)                                                                                                                                                |
| `FIREBASE_PROJECT_ID`         | —                                                         | Needed with the `firebase` verifier; if missing, the server falls back to `none` with a warning. With `gateway`, optional: when set, the token issuer is checked                                                          |
| `TRUSTED_IP_HEADER`           | —                                                         | Header with the real client IP behind a trusted proxy (e.g. `CF-Connecting-IP`). From a list (`X-Forwarded-For`), the last entry                                                                                          |
| `TRUSTED_PROXY_SECRET`        | —                                                         | Secret the proxy adds to every request, in `TRUSTED_PROXY_SECRET_HEADER`: 32+ visible ASCII characters. A request without it gets a plain 403 ([going around the proxy](security.md#going-around-the-proxy))              |
| `TRUSTED_PROXY_SECRET_HEADER` | `X-Proxy-Secret`                                          | The header carrying `TRUSTED_PROXY_SECRET`. Cloudflare reserves names starting with `cf-` and `x-cf-`                                                                                                                     |
| `BLOCKED_IPS`                 | —                                                         | Comma-separated IPs and CIDR ranges refused on every call, logged in or not ([operator switches](security.md#operator-switches)). An IPv6 address blocks that address; write a prefix (`2001:db8:1:2::/64`) for a network |
| `ANONYMOUS_CREATE_DISABLED`   | `false`                                                   | `true`: anonymous callers can't start clipboards or add items and are asked to log in ([operator switches](security.md#operator-switches))                                                                                |
| `STREAM_EVENT_INTERVAL`       | `1s`                                                      | A stream sends at most one presence event, one event per clipboard and one per item in this time                                                                                                                          |
| `STREAM_PING_INTERVAL`        | `1m`                                                      | How often a stream asks its tab whether it's still there ([pings](devices.md#pings)). One call per open tab per interval, counted in `RATE_LIMIT_PUBLIC_PER_IP`                                                           |
| `BLOB_SWEEP_INTERVAL`         | `1m`                                                      | How often each instance deletes the blobs that are due ([deleting blobs on time](items.md#deleting-blobs-on-time))                                                                                                        |
| `BLOB_LIST_INTERVAL`          | `1h`                                                      | How often one instance lists storage itself for blobs older than any clipboard's, in case Redis lost data                                                                                                                 |
| `STREAM_CLEANUP_WAIT`         | `5s`                                                      | At shutdown, how long the API waits for open streams to clean up                                                                                                                                                          |
| `CLIPBOARD_SWEEP_INTERVAL`    | `5s`                                                      | How often each instance closes the clipboards that are due, ends the invites whose device went offline and fails the uploads whose tab did                                                                                |

An empty value counts as unset. A bad value stops the API at startup with a message naming every bad variable (never
its value, since some hold credentials).

## Value formats

- **Sizes:** a number of bytes or a value with a unit, in powers of 1024: `8KB`, `10MB`, `10GB`.
- **Durations:** a whole number with `s`, `m`, `h` or `d`: `30s`, `10m`, `24h`, `7d`. The ones the API waits for
  (`PRESENCE_TTL`, `STREAM_EVENT_INTERVAL`, `STREAM_PING_INTERVAL`, `STREAM_CLEANUP_WAIT`, `CLIPBOARD_SWEEP_INTERVAL`, `BLOB_SWEEP_INTERVAL`)
  are at most `24d`.
- **Rates:** an amount per duration: `600/1m`, or a size for byte limits, `10GB/1h`.
- **Counts:** a whole number, at least 1.
- **`unlimited`:** only for the `LIMIT_<TIER>_*` variables. For an item size it means 10 GB, the largest item. The
  abuse limits below always have a number.

## Abuse limits

These have real defaults even when self-hosted: a server open to the internet needs them as much as the hosted one.
See [docs/devices.md](devices.md#keeping-anonymous-devices-from-flooding-the-api), [docs/clipboards.md](clipboards.md),
[docs/joining.md](joining.md) and [docs/items.md](items.md).

| Variable                           | Default    | Description                                                                               |
| ---------------------------------- | ---------- | ----------------------------------------------------------------------------------------- |
| `RATE_LIMIT_ENABLED`               | `true`     | `false` turns off the two per-call limits below, for a server limited at its edge instead |
| `RATE_LIMIT_PUBLIC_PER_IP`         | `600/1m`   | Public RPC calls per public IP (IPv6: per `/64`)                                          |
| `RATE_LIMIT_AUTH_PER_USER`         | `600/1m`   | Authenticated RPC calls per signed-in user                                                |
| `RATE_LIMIT_CODES_PER_IP`          | `100/1h`   | Clipboard codes issued to anonymous callers per public IP (new clipboards and _New code_) |
| `RATE_LIMIT_CODES_PER_USER`        | `30/1h`    | Clipboard codes issued per signed-in user                                                 |
| `RATE_LIMIT_LOOKUPS_PER_IP`        | `30/1m`    | Code lookups per public IP                                                                |
| `RATE_LIMIT_JOINS_PER_IP`          | `60/1h`    | Join requests per public IP                                                               |
| `RATE_LIMIT_UPLOAD_BYTES_PER_IP`   | `10GB/1h`  | Bytes anonymous tabs may declare for upload per public IP                                 |
| `RATE_LIMIT_UPLOAD_BYTES_PER_USER` | `100GB/1h` | Bytes a signed-in user may declare for upload, across all its devices                     |
| `RATE_LIMIT_DOWNLOADS_PER_IP`      | `6000/1h`  | Download URLs per public IP                                                               |
| `RATE_LIMIT_DOWNLOAD_BYTES_PER_IP` | `100GB/1h` | Bytes anonymous tabs may download per public IP                                           |
| `PRESENCE_TTL`                     | `1m`       | How long a device stays online after its last heartbeat                                   |
| `STREAM_MAX_PER_IP`                | `1000`     | Open streams per public IP (IPv6: per `/64`)                                              |
| `PRESENCE_MAX_NEARBY`              | `50`       | Most devices listed under "On this network"                                               |
| `CLIPBOARD_MAX_PENDING`            | `20`       | Waiting (and recently ended) join requests one clipboard holds                            |

## Tiers and limits (`packages/config`)

Sizes, durations and `unlimited` as in [value formats](#value-formats).

The web app has no setting of its own for these: the API sends each tab its limits when it connects. A logged-out visitor
also sees the largest file a login would allow ("Up to 10 MB per file, or 100 MB with a free login"), from the
`DEFAULT_TIER`'s `LIMIT_<TIER>_MAX_ITEM_SIZE`, when login is on and it's higher than `LIMIT_ANONYMOUS_MAX_ITEM_SIZE`.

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
| `LIMIT_FREE_MAX_DEVICES`                | `10`                | `10`                   |
| `LIMIT_PAID_MAX_DEVICES`                | `unlimited`         | `100`                  |
| `CLIPBOARD_IDLE_TTL`                    | `10m`               | `10m`                  |
| `CLIPBOARD_MAX_LIFETIME`                | `24h`               | `24h`                  |
| `ITEM_STORAGE_GRACE`                    | `20m`               | `20m`                  |
| `CLIPBOARD_CODE_COOLDOWN`               | `7d`                | `7d`                   |
| `CLIPBOARD_MAX_ITEMS`                   | `100`               | `100`                  |
| `CLIPBOARD_MAX_UPLOADED_ITEMS`          | `300`               | `300`                  |
| `ITEM_HEADER_MAX_SIZE`                  | `8KB`               | `8KB`                  |
| `ITEM_PART_SIZE`                        | `16MB`              | `16MB`                 |
| `ITEM_UPLOAD_URL_TTL`                   | `15m`               | `15m`                  |
| `ITEM_DOWNLOAD_URL_TTL`                 | `5m`                | `5m`                   |

`LIMIT_<TIER>_MAX_DEVICES` caps the devices registered to one account: 10 per free account by default, unlimited for
paid. Set it higher, or to `unlimited`, for more. `CLIPBOARD_MAX_ITEMS` and
`CLIPBOARD_MAX_UPLOADED_ITEMS` count one uploader's items in a clipboard, at once and ever. `ITEM_PART_SIZE` is from
5MB to 16MB, and `ITEM_UPLOAD_URL_TTL` and `ITEM_DOWNLOAD_URL_TTL` are at most 7d, the longest storage services sign a
URL for. See [docs/items.md](items.md).

A clipboard closes after `CLIPBOARD_IDLE_TTL` with no activity (a device joining, an item being added or an upload
reporting progress), or after `CLIPBOARD_MAX_LIFETIME` in total. The owner can extend an idle clipboard back to the full `CLIPBOARD_IDLE_TTL`.
When a clipboard closes, its blobs are deleted; as a safety net, each blob is stored with an expiry of its upload
time + `CLIPBOARD_MAX_LIFETIME` + `ITEM_STORAGE_GRACE`. See
[when a clipboard closes](transfer-protocol.md#when-a-clipboard-closes).

When a clipboard closes, or its owner replaces its code, the code isn't given to another clipboard for
`CLIPBOARD_CODE_COOLDOWN`. Anyone who uses it in that time is told the clipboard has closed. See
[the clipboard code](transfer-protocol.md#the-clipboard-code).

## Web app (`apps/web`, build time)

A build reads these from the environment and the repo-root `.env`. A Docker image build reads neither: pass
`VITE_API_URL`, `VITE_CONTACT_EMAIL`, `VITE_SITE_URL`, `VITE_PRERENDER`, and the login values when login is on, as build arguments (see
[self-hosting](self-hosting.md)).
None of them is a secret: they end up in the page.

| Variable                    | Default                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | —                                      | The API the web app talks to: its URL (`https://api.example.com`), or a path on the web app's own origin (`/`, `/api`) that a reverse proxy sends to the API, so one build works behind any hostname. `mock`: the in-tab demo, with no API. Unset: the demo in `vite` dev; a build requires it                                                                                                                                                                                                     |
| `VITE_GITHUB_URL`           | `https://github.com/nwebxyz/clipboard` | Source code link in the header and footer. Empty hides it                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `VITE_CONTACT_EMAIL`        | `hello@clipboard.now`                  | The address on the Contact page (`/contact`). Set your own when you host the app yourself. Empty: no Contact page, and no link to it in the header and footer                                                                                                                                                                                                                                                                                                                                      |
| `VITE_SITE_URL`             | —                                      | The web app's own address, `https://clip.example.com`, with no path. Search engines and link previews are told it: canonical URLs, the share image, `sitemap.xml`, `llms.txt` and the structured data. Unset: none of these                                                                                                                                                                                                                                                                        |
| `VITE_PRERENDER`            | `false`                                | `true`: the build writes each page's text into its HTML, for crawlers that run no JavaScript. React draws the page again in its place. Anything but `true`, `false` or empty fails the build                                                                                                                                                                                                                                                                                                       |
| `VITE_AUTH_PROVIDER`        | `none`                                 | `firebase` or `none`. Keep it the same as `AUTH_PROVIDER`. `firebase` turns login on only with all four `VITE_FIREBASE_*` values below; without one of them the web app runs anonymous-only and logs one warning naming what's missing                                                                                                                                                                                                                                                             |
| `VITE_LOGIN_PROVIDERS`      | `google`                               | The ways to log in, comma-separated, in the order the login pop-up lists them: `google`, `github`, `microsoft`, `apple`, `facebook`, `twitter`, and `email`, an email field that sends a sign-in link (no password), always last in the pop-up, under the others, wherever it's listed. With one provider and no `email`, _Log in_ opens it at once. Enable each one in the Firebase project (`email`: Email/Password with Email link). Any other name fails the build. Read only when login is on |
| `VITE_FIREBASE_API_KEY`     | —                                      | Needed when `VITE_AUTH_PROVIDER=firebase` (as are the three below). From the Firebase project's web app settings                                                                                                                                                                                                                                                                                                                                                                                   |
| `VITE_FIREBASE_AUTH_DOMAIN` | —                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `VITE_FIREBASE_PROJECT_ID`  | —                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `VITE_FIREBASE_APP_ID`      | —                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Running without login

Leave `AUTH_PROVIDER=none` and `VITE_AUTH_PROVIDER=none` (the defaults). Clipboards then work with "On this
network", the clipboard code, and the clipboard link or QR only. There's no "My devices", and the login button is hidden.
