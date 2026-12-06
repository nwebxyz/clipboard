# @clipboard/api — backend service

> Status: planned. This file defines the service; code arrives with the first backend feature.

## Purpose

The single backend service for clipboard.now: a stateless **ConnectRPC** server (`@connectrpc/connect-node`) in
TypeScript. It's the only backend to start with. Signaling, devices and transfers share most of their state, so
splitting them now would only add deploy work. Add a new `services/<name>/` (with its own CLAUDE.md and Docker
target) only when there's a concrete reason, such as scaling signaling on its own.

## Responsibilities

- **Server info**: `ServerService.GetServerInfo` (login on/off today; public tier limits are planned fields, added with
  `packages/config`).
- **Auth**: verify the caller's token through an `AuthVerifier` interface. Implementations: `firebase`
  (Firebase Admin token verification) and `none` (everyone is anonymous). Selected by `AUTH_PROVIDER`.
- **Devices**: register and remove devices, store device info and public keys, list "My devices".
- **Presence**: track online devices per public IP for "On this network".
- **Pairing**: issue and redeem 6-character codes and QR sessions, and run the sender-approval flow.
- **Signaling**: relay WebRTC offers, answers and ICE candidates between peers.
- **Transfers / cloud drop**: transfer metadata, upload and download URLs for encrypted blobs, lifetimes and
  cleanup.

## Data

| Store          | Holds                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| Redis          | Ephemeral: presence (TTL), pairing codes (TTL), approvals, signaling pub/sub between instances, rate limits |
| MongoDB        | Durable: users (with `tier`), devices, transfer item metadata                                               |
| Object storage | Encrypted blobs only. `STORAGE_DRIVER=s3` (any S3-compatible service; RustFS in docker-compose) or `disk`   |

Every MongoDB document and Redis value is a Protobuf message from `@clipboard/proto`.

## Must not

- Ever receive plaintext content or keys. It stores and relays ciphertext only.
- Keep state in memory between requests. It runs as several stateless instances (e.g. on Cloud Run), and shared
  state goes in Redis.
- Hard-code limits or lifetimes. Read them from `@clipboard/config`.
- Trust the client for its IP. Read it from the configured `TRUSTED_IP_HEADER`, and only when running behind a
  proxy that sets it.

## Real-time flows

Browsers support only unary and server-streaming ConnectRPC calls. Presence, approvals and signaling are a
server-streaming `Subscribe…` RPC plus unary `Send…` RPCs, fanned out across instances through Redis pub/sub.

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
| `FIREBASE_PROJECT_ID`                                                               | —                                     | Needed when `firebase`                     |
| `TRUSTED_IP_HEADER`                                                                 | —                                     | e.g. `CF-Connecting-IP`, `X-Forwarded-For` |
| `DEFAULT_TIER`                                                                      | `free`                                | Tier for new users                         |

Tier limits and lifetimes are listed in [`docs/configuration.md`](../../docs/configuration.md).
