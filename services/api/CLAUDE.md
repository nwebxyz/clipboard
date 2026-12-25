# @clipboard/api — backend service

> Status: built: the foundation (env config, the HTTP server with `GET /health`, the trusted proxy's secret and CORS,
> the per-call pipeline, `PublicHandler` / `AuthHandler`, error helpers, and the user and rate-limit stores on Redis,
> PostgreSQL and MongoDB); devices (`AuthDeviceService`, `PublicDeviceService.UpdatePresence`, the per-call device
> check, the device store on PostgreSQL and MongoDB); the live stream with presence (`PublicStreamService.Subscribe`,
> the presence store and the event bus on Redis); clipboards (`PublicClipboardService` Create, Extend, New code, Close
> and Leave, the clipboard stores on Redis, the close sweep, clipboard events on the stream and the takeover on a
> reconnect); joining (Lookup, invites, the three steps, Accept, Decline and Remove, and the sweep ending the invites
> of offline devices); object storage (`BlobStorage` with its three drivers, and the signed URLs of `disk`); items
> (`PublicItemService`, the item stores on Redis, what a clipboard change means for its items, item events on the
> stream, the blob sweep, and the close sweep failing uploads whose tab is gone); the user and device caches on their
> own Redis (`CACHE_REDIS_URL`). The `gcs` driver hasn't run against a real bucket yet.

## Purpose

The single backend service for clipboard.now: a stateless **ConnectRPC** server (`@connectrpc/connect-node`) in
TypeScript. It's the only backend to start with. Clipboards, devices and items share most of their state, so
splitting them now would only add deploy work. Add a new `services/<name>/` (with its own CLAUDE.md and Docker
target) only when there's a concrete reason, such as scaling clipboard events on their own.

## Responsibilities

- **Auth**: work out who is calling (user + tier) through the `IdentityVerifier` interface, and split every
  API into public and authenticated handlers. See [Authentication](#authentication) below.
- **Devices**: register and remove devices, store device info and public keys, list "My devices".
- **Presence**: track online devices per public IP for "On this network".
- **Clipboards**: create clipboards and assign them a random, public code that is neither in use nor cooling
  down; keep a tombstone of every closed or replaced code for `CLIPBOARD_CODE_COOLDOWN` and answer "closed" for
  it; give a joining device the owner's public key before taking its own; relay invites, join requests, approvals,
  public keys and signatures; rate-limit lookups and join requests per IP, and hold at most `CLIPBOARD_MAX_PENDING`
  waiting entries per clipboard; enforce the owner's `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES` (every member counts, own devices included) and
  each user's `LIMIT_<TIER>_MAX_CLIPBOARDS`. Track whether each owner is active. List a signed-in account's open
  clipboards (those owned by its devices) and let any of its devices close one. Keep each clipboard alive while
  it's used: reset its idle TTL when a device joins, an item is added, an upload reports progress or the owner extends
  it; close it at
  `CLIPBOARD_IDLE_TTL` / `CLIPBOARD_MAX_LIFETIME` or when it's closed; tell every member. Only send each member the
  events that involve it.
- **Items** ([docs/items.md](../../docs/items.md)): signed upload URLs per part and signed download URLs (the API
  never carries an item's bytes), wrapped keys (each delivered only to the tab it's wrapped for), size limits by
  the uploader's tier, item limits per clipboard, upload bytes per IP (anonymous) or per user. When a clipboard
  closes, delete its blob prefix; on cancel, failure or delete, abort or delete at once; a sweep deletes every blob
  past upload time + `CLIPBOARD_MAX_LIFETIME` + `ITEM_STORAGE_GRACE`, from a blob expiry index (a Redis sorted set
  that doesn't expire with the clipboard; an entry goes only once storage confirms the delete), plus a last pass
  that lists storage by age. Bucket lifecycle rules are only a backstop.

## Data

| Store          | Holds                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis          | Ephemeral: one presence record per stream (TTL), clipboards, members and item metadata (clipboard TTL), codes and their tombstones (`CLIPBOARD_CODE_COOLDOWN`), the close-time index, the account and device indexes, the open-invite index, the item and open-upload indexes, item counts, the blob expiry index (outlives clipboards), event pub/sub, rate limits |
| Database       | Durable, signed-in users only: users (with `tier`), devices and their long-term public keys. `DATABASE_DRIVER=postgres` (default) or `mongodb`. Not connected with login off                                                                                                                                                                                        |
| Object storage | Encrypted blobs only. `STORAGE_DRIVER=disk` (default), `s3` (any S3-compatible service) or `gcs`                                                                                                                                                                                                                                                                    |
| Cache Redis    | Optional (`CACHE_REDIS_URL`), signed-in users only: copies of users and registered devices, so a signed-in call doesn't read the database each time. Every key expires. Best effort: while it fails, calls read the database                                                                                                                                        |

Every database record and Redis value is a Protobuf message from `@clipboard/proto`, except plain counters and
indexes of IDs (rate limits, stream and item counts, the close-time, account, device, open-invite, item and open-upload
indexes, the blob expiry index), which stay plain Redis numbers and sets
([proto rule 8](../../packages/proto/CLAUDE.md), which also says how a message is stored).

### Stores behind interfaces

Every store is reached through an interface, one per job (`UserStore`, `DeviceStore`, `RateLimiter`, the presence
and clipboard stores, the event bus, `BlobStorage`), never a generic key-value layer, so each backend can use what
it's good at (a transaction in PostgreSQL, an upsert in MongoDB, a Lua script in Redis). Each backend is its own
implementation, and every interface also has an in-memory one for unit tests. Handlers never use a Redis, database
or storage client directly.

A cache sits in front of a store as a wrapper that implements the same interface (`cachedUserStore`,
`cachedDeviceStore`, each over a `RecordCache` of its own kind), so every backend gets it without changing, and
handlers and the pipeline can't tell it's there. `withCaches` (`src/cache/open.ts`) puts each one that's switched on
in front of the database's store, and every read and change goes through the result. With a cache Redis
(`CACHE_REDIS_URL`), the two reads on every signed-in call are copies:

- **The user** (`CACHE_USERS_ENABLED`): kept for `CACHE_USERS_TTL` after the database answered. A tier the payments
  system writes applies up to `CACHE_USERS_TTL` later.
- **The caller's device**, for the device check (`CACHE_DEVICES_ENABLED`): a registered device is kept for
  `CACHE_DEVICES_TTL`; an unregistered one isn't kept. Every change to a device through `DeviceStore` drops its copy,
  so a copy is never older than the last change unless that drop failed. Listing and counting devices read the
  database.

`invalidate` drops a copy. The cache Redis connects in the background, so the API starts without it, and a cache call
that fails is logged and answered by the database.

The database holds only signed-in users' data. With login off (`AUTH_PROVIDER=none`, or the fallback to `none`), the
API doesn't connect to one at all.

## Code layout

| Path                           | What it is                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/main.ts`                  | Startup and shutdown: config, blocklist, Redis, the database and user cache (login on only), the server; at shutdown, waits for streams' cleanup |
| `src/server/`                  | The `node:http` server (`app.ts`), `GET /health`, the proxy secret (`proxy.ts`), CORS, services by name (`routes.ts`), failures (`failures.ts`)  |
| `src/pipeline.ts`              | The per-call pipeline (Connect's request gate), and `CallerCheck` for checks on signed-in callers                                                |
| `src/auth/`                    | Callers, `PublicHandler` / `AuthHandler`, the device ID, and the login verifiers (firebase, gateway)                                             |
| `src/services/`                | Every service the API serves (`index.ts`), one `Public_<Domain>.ts` / `Auth_<Domain>.ts` each                                                    |
| `src/stores/`                  | Store interfaces and their in-memory versions, and the proto record codec (`records.ts`)                                                         |
| `src/presence/`, `src/events/` | The presence store and the event bus on Redis                                                                                                    |
| `src/clipboards/`              | The clipboard stores on Redis: clipboards and their members, codes, the account and device indexes, the open-invite index                        |
| `src/items/`                   | The item stores on Redis: items with their counts and ended records, the open-upload index, the blob expiry index                                |
| `src/storage/`                 | `BlobStorage` on disk (and the routes that serve its signed URLs), S3 and Google Cloud Storage; `open.ts` picks one                              |
| `src/services/device/`         | `Auth_Device`, `Public_Device`, the per-call device check, name and key checks                                                                   |
| `src/services/stream/`         | `Public_Stream` (the live stream), presence snapshots, the clipboards and items on a stream, `Event.Limits`, and the registry shutdown waits for |
| `src/services/clipboard/`      | `Public_Clipboard`, the clipboard domain (every change and what follows from it), joining, member rules, each tab's view, the close sweep        |
| `src/services/item/`           | `Public_Item`, item rules, each tab's view, joining an upload's parts, how items end (`life.ts`), and the blob sweep                             |
| `src/db/`                      | `Database`: PostgreSQL and MongoDB, plus an in-memory one for unit tests                                                                         |
| `src/cache/`                   | The cache Redis (`RecordCache` on Redis), `cachedUserStore` and `cachedDeviceStore`, and `withCaches`, which puts them in front of the database  |
| `migrations/postgres/`         | PostgreSQL migrations: one SQL file per change, applied by node-pg-migrate at startup                                                            |
| `src/paths.ts`                 | Folders read at run time (the migrations), the same from `src/` and `dist/`                                                                      |
| `src/net/ip.ts`                | The client IP (`ClientIpResolver`), `/64` groups and `BLOCKED_IPS`                                                                               |
| `src/errors.ts`, `src/log.ts`  | Typed error helpers; one JSON line per log event                                                                                                 |
| `src/testing/`                 | Test support: `startTestApi` (a real API on a free port, in-memory stores), integration stores, and a stand-in for S3 and GCS                    |

Unit tests (`*.test.ts`) need no Docker. Integration tests (`*.integration.test.ts`) run against docker-compose's
Redis, PostgreSQL and MongoDB, each file in its own database. PostgreSQL migrations are plain SQL files in
`migrations/postgres/`, one per change, each with an `-- Up Migration` and a `-- Down Migration` section. Create one
with `migrate:create <name>` (e.g. `create-devices`). node-pg-migrate applies the pending ones in name order when the
API starts, each in its own transaction and under an advisory lock (instances starting together wait for each other),
and records them in the `pgmigrations` table. Add the next file; never edit one that has shipped. `migrate:down` undoes
the last one, for development. Deployments ship `migrations/` next to `dist/`.

## Must not

- Ever receive plaintext content or keys. It stores and relays ciphertext only.
- Serve blobs with `s3` or `gcs`. Only `disk` gives the server routes under `/blobs/` (`openStorage`, in
  `src/storage/open.ts`); with a bucket, devices upload to and download from the bucket itself.
- Run, load or interpret a blob. It's bytes someone else chose: the API only writes, reads, renames and deletes it,
  under a name it made itself. With `disk`, its folders are 700 and its files 600 (`src/storage/disk.ts`), and a
  download goes out as an attachment a browser won't display
  ([security invariant 10](../../docs/security.md#invariants)).
- Keep state in memory between requests. It runs as several stateless instances (e.g. on Cloud Run), and shared
  state goes in Redis.
- Hard-code limits or lifetimes. Read them from `@clipboard/config`. The API is the one place limits are
  enforced; oversize or expired requests get a clear error the clients can show.
- Trust the client for its IP. Read it from the configured `TRUSTED_IP_HEADER`, and only when running behind a
  proxy that sets it. When the header holds a list (`X-Forwarded-For`), the API takes the **last** entry, the one
  the proxy in front of it added; when it's missing or isn't an IP, the socket address. Behind several proxies, use
  a single-value header such as `CF-Connecting-IP`. The choice sits behind a `ClientIpResolver` interface, so
  another rule can be added later. When the API can also be reached without that proxy (a platform's own URL), the
  header is only trustworthy with `TRUSTED_PROXY_SECRET` set (see [before any call](#before-any-call)).
- Log, or put in an error, the value of `TRUSTED_PROXY_SECRET` or of the header that carries it.

## Before any call

Two checks run on every request before CORS, the per-call pipeline or reading the body (`src/server/app.ts`), in
this order:

1. **`GET /health`** (and `HEAD`, with any query) answers 200 `ok`, with no device secret and no proxy secret, for a
   platform's probes and a load balancer's monitor. It checks nothing else (Redis, the database): restarting an
   instance wouldn't fix them. Not `/healthz`: Cloud Run reserves paths ending in `z` on its public URL.
2. **The trusted proxy's secret** (`src/server/proxy.ts`): with `TRUSTED_PROXY_SECRET` set, every other request,
   `/blobs/` included, whose `TRUSTED_PROXY_SECRET_HEADER` (default `X-Proxy-Secret`) doesn't hold it gets a plain
   403 (no body, no CORS headers, no Redis or database call), and the connection closes, so Node doesn't read the
   body. The two are compared as SHA-256 hashes with `timingSafeEqual`, so the time taken tells neither the secret
   nor its length. Unset (the default): no check, so self-hosters need nothing new. Why: [going around the
   proxy](../../docs/security.md#going-around-the-proxy).

## Authentication

### Two kinds of API

Every API is either **public** (anyone, logged in or not: clipboards, "On this network" invites, code and link
joins, presence, items) or **authenticated** (logged-in users only: "My devices", the account's clipboards,
account). The split is visible everywhere:

- **Contracts:** each domain defines up to two services, `Public<Domain>Service` and `Auth<Domain>Service`
  (e.g. `PublicClipboardService`, `AuthDeviceService`). See [proto rule 4](../../packages/proto/CLAUDE.md).
- **Files:** each one is implemented in its own file, `Public_<Domain>.ts` and `Auth_<Domain>.ts`
  (e.g. `src/services/clipboard/Public_Clipboard.ts`). Never mix public and authenticated RPCs in one file.
- **Base classes:** a `Public_*` handler extends `PublicHandler`; an `Auth_*` handler extends `AuthHandler`.
  They live in `src/auth/` and are the only way handlers learn who is calling:

| Base class      | Method             | Returns                           | Without valid login                 |
| --------------- | ------------------ | --------------------------------- | ----------------------------------- |
| `PublicHandler` | `this.caller(ctx)` | `PublicCaller`: `{ user?, tier }` | `{ tier: 'anonymous' }`             |
| `AuthHandler`   | `this.caller(ctx)` | `AuthCaller`: `{ user, tier }`    | throws ConnectRPC `unauthenticated` |

Both callers also carry `clientIp` (from `TRUSTED_IP_HEADER`), `ipGroup` (what per-IP limits count under: the
IPv4 address, or the IPv6 `/64`) and `device: { id }`. `user` is
`{ id, email?, name?, picture? }`.
`tier` comes from the user's database record (`DEFAULT_TIER` for a new user), or is `anonymous`. Handlers make
their decisions (limits, lifetimes, what to list) from this result only, never from raw headers.

A public API that receives an **invalid or expired** token rejects it with `unauthenticated`, instead of
quietly treating the caller as anonymous. Otherwise a logged-in user with a stale token would silently get
anonymous limits.

With `AUTH_PROVIDER=none`, no `Auth*Service` is mounted (calls get `unimplemented`), and every public caller
is anonymous.

### Device identity

Every call sends the device secret in the `x-device-secret` header; the device ID is a hash of it (see
[docs/devices.md](../../docs/devices.md)). Both base classes derive `caller.device` from it, with no I/O: a missing
or malformed header is rejected with `unauthenticated` and `DeviceError` `REASON_DEVICE_SECRET_INVALID` before any Redis or database call. `CORS_ORIGINS` handling
must allow the header.

- Anonymous calls never read or write the database. Only signed-in calls do.
- Every RPC is rate-limited: public RPCs per public IP (`RATE_LIMIT_PUBLIC_PER_IP`; IPv6 grouped by `/64`),
  checked before the login; authenticated RPCs per user (`RATE_LIMIT_AUTH_PER_USER`), checked after it.
  `RATE_LIMIT_ENABLED=false` turns both off; the domain limits stay on. A limit counts only calls that reach its
  step: a blocked IP or a bad device secret is counted by none, and an authenticated call without a valid login isn't
  counted per user. A public call with an invalid login token is counted per IP, which also bounds token guessing.
  Limits sit behind a `RateLimiter` interface (Redis by default, through `rate-limiter-flexible`, fixed windows),
  written as an amount per period (`600/1m`, `10GB/1h`).
- The pipeline runs as Connect's request gate: once the headers are in, before the body is read, decompressed or
  parsed, so a refused call costs no body. A body over `REQUEST_MAX_SIZE` (1 MiB by default, after decompression) is
  refused with `resource_exhausted`.
- Streams are capped per IP (`STREAM_MAX_PER_IP`), and clipboard codes are rate limited
  (`RATE_LIMIT_CODES_PER_USER` signed in, `RATE_LIMIT_CODES_PER_IP` anonymous). Every variable, the domain docs'
  included, is in [docs/configuration.md](../../docs/configuration.md), and `@clipboard/config/server` reads and
  checks them all.
- Operator switches ([docs/security.md](../../docs/security.md#operator-switches)): a caller whose public IP
  matches `BLOCKED_IPS` (addresses and CIDR ranges, parsed once at startup) gets `permission_denied` with
  `AccessError` `REASON_IP_BLOCKED` on every RPC, right after the IP is read and before rate limits or any Redis
  or database call. Entries match the caller's full address: an IPv6 entry without a prefix blocks that one
  address, and a whole network is blocked by writing its prefix (`2001:db8:1:2::/64`). With `ANONYMOUS_CREATE_DISABLED=true`, anonymous `CreateClipboard` and `CreateItem` get
  `permission_denied` with `AccessError` `REASON_LOGIN_REQUIRED`, and `Event.Limits.create_disabled`
  is set for anonymous streams.
- Right after `Connected`, every stream gets `Event.Limits`: the caller's tier limits, `create_disabled` and
  `presence_ttl` (the API's `PRESENCE_TTL`: the tab reconnects after that long without an event), so the client
  checks before it starts. An anonymous stream also gets `login_max_item_size`, the `DEFAULT_TIER`'s largest item,
  when login is on and that's higher than its own. The API still enforces every limit itself.
- Errors the client must tell apart carry a `<Domain>Error` detail
  ([proto rule 11](../../packages/proto/CLAUDE.md)). A bare `resource_exhausted` means "rate limited".

### Verifying identity

`IdentityVerifier` reads the request headers and returns the verified identity, `null` when there are no
credentials, or throws when credentials are present but invalid. `AUTH_VERIFIER` picks the implementation:

- **`firebase`** (default, for self-hosting): verifies `Authorization: Bearer <Firebase ID token>` with the
  Firebase Admin SDK against `FIREBASE_PROJECT_ID`.
- **`gateway`**: an API gateway (e.g. Google Cloud Endpoints / ESPv2, or Google API Gateway) has already
  verified the Firebase token and forwards its claims in a header, so the API doesn't verify it again. The
  header (`AUTH_GATEWAY_HEADER`, default `X-Endpoint-API-UserInfo`; Google API Gateway uses
  `X-Apigateway-Api-Userinfo`) holds the token's claims as base64url JSON. Decode it without padding first,
  then with padding. `user_id` and `iss` are required; `email`, `name` and `picture` are optional (`email`
  can be empty with some sign-in providers). When `FIREBASE_PROJECT_ID` is set, `iss` must be
  `https://securetoken.google.com/<FIREBASE_PROJECT_ID>`.

The `gateway` mode **trusts the header without checking a signature**. Use it only when the API can't be reached
except through the gateway (private ingress or IAM-restricted). Otherwise anyone can forge the header. Public
methods must be configured at the gateway to allow calls without credentials, while still forwarding user info
when a token is sent. Clients don't change: they always send the Firebase ID token as a bearer token.

## Real-time flows

Browsers support only unary and server-streaming ConnectRPC calls. Each tab opens **one** `Subscribe` stream
(`clipboard.stream.v1`) that carries everything live: presence, clipboard state with its members (each tab gets its
own view: the owner every entry, a member only its own), and items with their wrapped keys. Everything else is a unary call. Events fan out across instances through Redis
pub/sub. A presence event is an empty "this changed" on a topic per IP group or account; a clipboard event carries the
clipboard's ID, on a topic per device (the owner's device and each device with an entry) and, for a clipboard on the
account, per owner user, so each stream that hears it rebuilds only that clipboard, in its own view. An item event
carries both IDs, on the topics of the devices that may see the item. The stream is the tab's presence: while it's open the device is online and the tab's clipboards have an
active owner. The API may never see a connection close, so it pings the tab every `STREAM_PING_INTERVAL` and ends a
stream whose last ping has no answer ([pings](../../docs/devices.md#pings)). A connection with nothing moving for `PRESENCE_TTL` is closed (a client that stops reading), so a
stream never outlives its presence record. A close sweep on every instance closes clipboards that are due (idle or maximum lifetime), from a
Redis sorted set by close time, every `CLIPBOARD_SWEEP_INTERVAL`, so they close on time even with no stream watching;
it also ends the invites whose device, and fails the uploads whose tab, has been offline for `PRESENCE_TTL`. A blob
sweep on every instance deletes the blobs that are due, every `BLOB_SWEEP_INTERVAL`. See
[docs/clipboards.md](../../docs/clipboards.md) and [docs/items.md](../../docs/items.md#deleting-blobs-on-time). Members are a hash per clipboard in Redis, at most one live entry per
device; an invite goes to every open tab of the target device; ended entries are deleted `PRESENCE_TTL` after they
end. See [docs/joining.md](../../docs/joining.md).

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol` (the member transitions, codes and clipboard timing), `@clipboard/config`,
and `@clipboard/crypto` for the device ID (`deviceIdFromSecret`, `fromBase64Url`), random IDs and the key commitment
check (`commitmentMatches`). Redis, PostgreSQL, MongoDB, S3, GCS (with `google-auth-library`) and Firebase Admin client
libraries, `fast-xml-parser` for GCS's XML API, `rate-limiter-flexible`, and `node-pg-migrate` for PostgreSQL
migrations.

## Commands

```sh
yarn workspace @clipboard/api dev               # tsx watch; reads the repo-root .env
yarn workspace @clipboard/api build             # esbuild → dist/main.js
yarn workspace @clipboard/api start             # node dist/main.js
yarn workspace @clipboard/api test              # unit tests: no Docker
yarn workspace @clipboard/api test:integration  # needs: docker compose up -d --wait redis postgres mongo
yarn workspace @clipboard/api migrate:create <name>  # new SQL file in migrations/postgres
yarn workspace @clipboard/api migrate:down [N]  # undo the last N migrations (default 1); reads the repo-root .env
```

The build bundles the service (e.g. esbuild): its relative imports have no extension and the workspace packages
export TypeScript source, so plain `tsc` output can't run on Node as it is.

## Env vars

| Var                                                                                 | Default                                                   | Notes                                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| `PORT`                                                                              | `8080`                                                    |                                                                     |
| `CORS_ORIGINS`                                                                      | `http://localhost:5173`                                   | Comma-separated web origins                                         |
| `REDIS_URL`                                                                         | `redis://localhost:6379`                                  |                                                                     |
| `DATABASE_DRIVER`                                                                   | `postgres`                                                | `postgres` or `mongodb`. Not connected with login off               |
| `POSTGRES_URL`                                                                      | `postgres://clipboard:clipboard@localhost:5432/clipboard` | When `postgres`                                                     |
| `MONGODB_URI`                                                                       | `mongodb://localhost:27017/clipboard`                     | When `mongodb`                                                      |
| `STORAGE_DRIVER`                                                                    | `disk`                                                    | `disk`, `s3` or `gcs`                                               |
| `STORAGE_DISK_PATH`                                                                 | `./data/blobs`                                            | When `disk`                                                         |
| `API_PUBLIC_URL`                                                                    | `http://localhost:<PORT>`                                 | When `disk`: the API as browsers reach it                           |
| `STORAGE_DISK_SIGNING_SECRET`                                                       | `"<random>"`                                              | When `disk`: signs its URLs. `"<random>"`: a new one at each start  |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | —                                                         | When `s3`                                                           |
| `GCS_BUCKET`                                                                        | —                                                         | When `gcs`                                                          |
| `AUTH_PROVIDER`                                                                     | `none`                                                    | `firebase` or `none`                                                |
| `AUTH_VERIFIER`                                                                     | `firebase`                                                | `firebase` or `gateway`                                             |
| `AUTH_GATEWAY_HEADER`                                                               | `X-Endpoint-API-UserInfo`                                 | When `gateway`                                                      |
| `FIREBASE_PROJECT_ID`                                                               | —                                                         | Needed with `firebase` verifier                                     |
| `TRUSTED_IP_HEADER`                                                                 | —                                                         | e.g. `CF-Connecting-IP`, `X-Forwarded-For`                          |
| `TRUSTED_PROXY_SECRET`                                                              | —                                                         | 32+ visible ASCII characters. Set: requests without it get a 403    |
| `TRUSTED_PROXY_SECRET_HEADER`                                                       | `X-Proxy-Secret`                                          | The header carrying it. Not `cf-*` or `x-cf-*` behind Cloudflare    |
| `BLOCKED_IPS`                                                                       | —                                                         | Comma-separated IPs and CIDR ranges, refused on every call          |
| `RATE_LIMIT_ENABLED`                                                                | `true`                                                    | `false` turns off the per-call limits below (not the domain limits) |
| `RATE_LIMIT_PUBLIC_PER_IP`                                                          | `600/1m`                                                  | Public RPC calls per public IP                                      |
| `RATE_LIMIT_AUTH_PER_USER`                                                          | `600/1m`                                                  | Authenticated RPC calls per signed-in user                          |
| `ANONYMOUS_CREATE_DISABLED`                                                         | `false`                                                   | `true`: anonymous callers can't start clipboards or add items       |
| `DEFAULT_TIER`                                                                      | `free`                                                    | Tier for new users                                                  |
| `CACHE_REDIS_URL`                                                                   | —                                                         | The cache Redis. Unset: no cache                                    |
| `CACHE_USERS_ENABLED`                                                               | `true`                                                    | With `CACHE_REDIS_URL`: cache users                                 |
| `CACHE_USERS_TTL`                                                                   | `5m`                                                      | How long a cached user is kept                                      |
| `CACHE_DEVICES_ENABLED`                                                             | `true`                                                    | With `CACHE_REDIS_URL`: cache registered devices                    |
| `CACHE_DEVICES_TTL`                                                                 | `5m`                                                      | How long a cached device is kept                                    |

Tier limits, abuse limits, clipboard timing and the API's own intervals and sizes are listed in
[`docs/configuration.md`](../../docs/configuration.md).
