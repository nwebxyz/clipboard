# @clipboard/api — backend service

> Status: planned. This file defines the service; code arrives with the first backend feature.

## Purpose

The single backend service for clipboard.now: a stateless **ConnectRPC** server (`@connectrpc/connect-node`) in
TypeScript. It's the only backend to start with. Signaling, devices and transfers share most of their state, so
splitting them now would only add deploy work. Add a new `services/<name>/` (with its own CLAUDE.md and Docker
target) only when there's a concrete reason, such as scaling signaling on its own.

## Responsibilities

- **Auth**: work out who is calling (user + tier) through the `IdentityVerifier` interface, and split every
  API into public and authenticated handlers. See [Authentication](#authentication) below.
- **Devices**: register and remove devices, store device info and public keys, list "My devices".
- **Presence**: track online devices per public IP for "On this network".
- **Pairing and sessions**: issue and redeem 6-character codes and QR pairings, run the approval flow, and keep
  each open session alive while it's used: reset its idle TTL when an item starts or finishes, end it at
  `SESSION_IDLE_TTL` / `SESSION_MAX_LIFETIME` or when a side ends it, and tell both sides. When a code/QR
  session ends, delete its blobs that weren't downloaded.
- **Signaling**: relay WebRTC offers, answers and ICE candidates between peers.
- **Transfers / cloud drop**: transfer metadata, upload and download URLs for encrypted blobs, lifetimes and
  cleanup.

## Data

| Store          | Holds                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| Redis          | Ephemeral: presence (TTL), pairing codes (TTL), sessions (idle TTL), signaling pub/sub between instances, rate limits |
| MongoDB        | Durable: users (with `tier`), devices, transfer item metadata                                                         |
| Object storage | Encrypted blobs only. `STORAGE_DRIVER=s3` (any S3-compatible service; RustFS in docker-compose) or `disk`             |

Every MongoDB document and Redis value is a Protobuf message from `@clipboard/proto`.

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

Every API is either **public** (anyone, logged in or not: local and code/QR transfers, presence, signaling) or
**authenticated** (logged-in users only: "My devices", cloud drop, account). The split is visible everywhere:

- **Contracts:** each domain defines up to two services, `Public<Domain>Service` and `Auth<Domain>Service`
  (e.g. `PublicSessionService`, `AuthDeviceService`). See [proto rule 4](../../packages/proto/CLAUDE.md).
- **Files:** each one is implemented in its own file, `Public_<Domain>.ts` and `Auth_<Domain>.ts`
  (e.g. `src/services/session/Public_Session.ts`). Never mix public and authenticated RPCs in one file.
- **Base classes:** a `Public_*` handler extends `PublicHandler`; an `Auth_*` handler extends `AuthHandler`.
  They live in `src/auth/` and are the only way handlers learn who is calling:

| Base class      | Method             | Returns                           | Without valid login                 |
| --------------- | ------------------ | --------------------------------- | ----------------------------------- |
| `PublicHandler` | `this.caller(ctx)` | `PublicCaller`: `{ user?, tier }` | `{ tier: 'anonymous' }`             |
| `AuthHandler`   | `this.caller(ctx)` | `AuthCaller`: `{ user, tier }`    | throws ConnectRPC `unauthenticated` |

Both callers also carry `clientIp` (from `TRUSTED_IP_HEADER`). `user` is `{ id, email?, name?, picture? }`.
`tier` comes from the user's MongoDB document (`DEFAULT_TIER` for a new user), or is `anonymous`. Handlers make
their decisions (limits, lifetimes, what to list) from this result only, never from raw headers.

A public API that receives an **invalid or expired** token rejects it with `unauthenticated`, instead of
quietly treating the caller as anonymous. Otherwise a logged-in user with a stale token would silently get
anonymous limits.

With `AUTH_PROVIDER=none`, no `Auth*Service` is mounted (calls get `unimplemented`), and every public caller
is anonymous.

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

Browsers support only unary and server-streaming ConnectRPC calls. Presence, approvals, session events ("item
ready", "session ended") and signaling are a server-streaming `Subscribe…` RPC plus unary `Send…` RPCs, fanned
out across instances through Redis pub/sub.

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol`, `@clipboard/config`. Redis, MongoDB, S3 and Firebase Admin client
libraries.

## Commands (planned)

```sh
yarn workspace @clipboard/api dev
yarn workspace @clipboard/api build
yarn workspace @clipboard/api test
```

## Env vars (planned)

| Var                                                                                 | Default                               | Notes                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------ |
| `PORT`                                                                              | `8080`                                |                                            |
| `CORS_ORIGINS`                                                                      | `http://localhost:5173`               | Comma-separated web origins                |
| `REDIS_URL`                                                                         | `redis://localhost:6379`              |                                            |
| `MONGODB_URI`                                                                       | `mongodb://localhost:27017/clipboard` |                                            |
| `STORAGE_DRIVER`                                                                    | `disk`                                | `s3` or `disk`                             |
| `STORAGE_DISK_PATH`                                                                 | `./data/blobs`                        | When `disk`                                |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | —                                     | When `s3`                                  |
| `AUTH_PROVIDER`                                                                     | `none`                                | `firebase` or `none`                       |
| `AUTH_VERIFIER`                                                                     | `firebase`                            | `firebase` or `gateway`                    |
| `AUTH_GATEWAY_HEADER`                                                               | `X-Endpoint-API-UserInfo`             | When `gateway`                             |
| `FIREBASE_PROJECT_ID`                                                               | —                                     | Needed with `firebase` verifier            |
| `TRUSTED_IP_HEADER`                                                                 | —                                     | e.g. `CF-Connecting-IP`, `X-Forwarded-For` |
| `DEFAULT_TIER`                                                                      | `free`                                | Tier for new users                         |

Tier limits and lifetimes are listed in [`docs/configuration.md`](../../docs/configuration.md).
