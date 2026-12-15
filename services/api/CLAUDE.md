# @clipboard/api — backend service

> Status: planned. This file defines the service; code arrives with the first backend feature.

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
  public keys and signatures; rate-limit join requests per IP and per code; enforce the owner's `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES` (every member counts, own devices included) and
  each user's `LIMIT_<TIER>_MAX_CLIPBOARDS`. Track whether each owner is active. List a signed-in account's open
  clipboards (those owned by its devices) and let any of its devices close one. Keep each clipboard alive while
  it's used: reset its idle TTL when a device joins, an item is added or the owner extends it; close it at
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

| Store          | Holds                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis          | Ephemeral: one presence record per stream (TTL), clipboards, members and item metadata (clipboard TTL), codes and their tombstones (`CLIPBOARD_CODE_COOLDOWN`), the close-time index, the blob expiry index (outlives clipboards), event pub/sub, rate limits |
| MongoDB        | Durable: users (with `tier`), devices and their long-term public keys                                                                                                                                                                                         |
| Object storage | Encrypted blobs only. `STORAGE_DRIVER=s3` (any S3-compatible service; RustFS in docker-compose), `gcs` or `disk`                                                                                                                                              |

Every MongoDB document and Redis value is a Protobuf message from `@clipboard/proto`, except plain counters and
indexes of IDs (rate limits, stream counts, the blob expiry index), which stay plain Redis numbers and sets
([proto rule 8](../../packages/proto/CLAUDE.md)).

## Must not

- Ever receive plaintext content or keys. It stores and relays ciphertext only.
- Keep state in memory between requests. It runs as several stateless instances (e.g. on Cloud Run), and shared
  state goes in Redis.
- Hard-code limits or lifetimes. Read them from `@clipboard/config`. The API is the one place limits are
  enforced; oversize or expired requests get a clear error the clients can show.
- Trust the client for its IP. Read it from the configured `TRUSTED_IP_HEADER`, and only when running behind a
  proxy that sets it.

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

Both callers also carry `clientIp` (from `TRUSTED_IP_HEADER`) and `device: { id }`. `user` is
`{ id, email?, name?, picture? }`.
`tier` comes from the user's MongoDB document (`DEFAULT_TIER` for a new user), or is `anonymous`. Handlers make
their decisions (limits, lifetimes, what to list) from this result only, never from raw headers.

A public API that receives an **invalid or expired** token rejects it with `unauthenticated`, instead of
quietly treating the caller as anonymous. Otherwise a logged-in user with a stale token would silently get
anonymous limits.

With `AUTH_PROVIDER=none`, no `Auth*Service` is mounted (calls get `unimplemented`), and every public caller
is anonymous.

### Device identity

Every call sends the device secret in the `x-device-secret` header; the device ID is a hash of it (see
[docs/devices.md](../../docs/devices.md)). Both base classes derive `caller.device` from it, with no I/O: a missing
or malformed header is rejected with `unauthenticated` and `DeviceError` `REASON_DEVICE_SECRET_INVALID` before any Redis or MongoDB call. `CORS_ORIGINS` handling
must allow the header.

- Anonymous calls never read or write MongoDB. Only authenticated calls do.
- Public RPCs are rate-limited per public IP (IPv6 grouped by `/64`), streams are capped per IP
  (`STREAM_MAX_PER_IP`), and clipboard codes are rate limited (`RATE_LIMIT_CODES_PER_USER` signed in, `RATE_LIMIT_CODES_PER_IP`
  anonymous). The proposed variables
  are listed in [docs/devices.md](../../docs/devices.md) and [docs/clipboards.md](../../docs/clipboards.md); they're added to
  `docs/configuration.md` with the code that reads them.
- Operator switches ([docs/security.md](../../docs/security.md#operator-switches)): a caller whose public IP
  matches `BLOCKED_IPS` (addresses and CIDR ranges, parsed once at startup) gets `permission_denied` with
  `AccessError` `REASON_IP_BLOCKED` on every RPC, right after the IP is read and before rate limits or any Redis
  or MongoDB call. With `ANONYMOUS_CREATE_DISABLED=true`, anonymous `CreateClipboard` and `CreateItem` get
  `permission_denied` with `AccessError` `REASON_LOGIN_REQUIRED`, and `Event.Limits.create_disabled`
  is set for anonymous streams.
- Right after `Connected`, every stream gets `Event.Limits`: the caller's tier limits, `create_disabled` and
  `presence_ttl` (the API's `PRESENCE_TTL`: the tab reconnects after that long without an event), so the client
  checks before it starts. The API still enforces every limit itself.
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
own view: the owner every entry, a member only its own), and later item events and wrapped keys. Everything else is a unary call. Events fan out across instances through Redis
pub/sub. The stream is the tab's presence: while it's open the device is online and the tab's clipboards have an
active owner. A close sweep on every instance closes clipboards that are due (idle or maximum lifetime), from a
Redis sorted set by close time, so they close on time even with no stream watching. See
[docs/clipboards.md](../../docs/clipboards.md). Members are a hash per clipboard in Redis, at most one live entry per
device; an invite goes to every open tab of the target device; ended entries are deleted `PRESENCE_TTL` after they
end. See [docs/joining.md](../../docs/joining.md).

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol`, `@clipboard/config`. Redis, MongoDB, S3 and Firebase Admin client
libraries.

## Commands (planned)

```sh
yarn workspace @clipboard/api dev
yarn workspace @clipboard/api build
yarn workspace @clipboard/api test
```

The build bundles the service (e.g. esbuild): its relative imports have no extension and the workspace packages
export TypeScript source, so plain `tsc` output can't run on Node as it is.

## Env vars (planned)

| Var                                                                                 | Default                               | Notes                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------- |
| `PORT`                                                                              | `8080`                                |                                                               |
| `CORS_ORIGINS`                                                                      | `http://localhost:5173`               | Comma-separated web origins                                   |
| `REDIS_URL`                                                                         | `redis://localhost:6379`              |                                                               |
| `MONGODB_URI`                                                                       | `mongodb://localhost:27017/clipboard` |                                                               |
| `STORAGE_DRIVER`                                                                    | `disk`                                | `s3` or `disk`                                                |
| `STORAGE_DISK_PATH`                                                                 | `./data/blobs`                        | When `disk`                                                   |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | —                                     | When `s3`                                                     |
| `AUTH_PROVIDER`                                                                     | `none`                                | `firebase` or `none`                                          |
| `AUTH_VERIFIER`                                                                     | `firebase`                            | `firebase` or `gateway`                                       |
| `AUTH_GATEWAY_HEADER`                                                               | `X-Endpoint-API-UserInfo`             | When `gateway`                                                |
| `FIREBASE_PROJECT_ID`                                                               | —                                     | Needed with `firebase` verifier                               |
| `TRUSTED_IP_HEADER`                                                                 | —                                     | e.g. `CF-Connecting-IP`, `X-Forwarded-For`                    |
| `BLOCKED_IPS`                                                                       | —                                     | Comma-separated IPs and CIDR ranges, refused on every call    |
| `ANONYMOUS_CREATE_DISABLED`                                                         | `false`                               | `true`: anonymous callers can't start clipboards or add items |
| `DEFAULT_TIER`                                                                      | `free`                                | Tier for new users                                            |

Tier limits and clipboard timing are listed in [`docs/configuration.md`](../../docs/configuration.md).
