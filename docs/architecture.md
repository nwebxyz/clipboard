# Architecture

## Components

```mermaid
flowchart LR
  subgraph Clients
    W["apps/web<br/>React SPA"]
    M["apps/mobile<br/>Expo"]
  end
  subgraph Server
    A["services/api<br/>ConnectRPC, stateless"]
  end
  R[(Redis<br/>ephemeral)]
  D[(MongoDB<br/>durable)]
  S[(Object storage<br/>ciphertext only)]
  F[[Firebase Auth<br/>optional]]

  W -- ConnectRPC --> A
  M -- ConnectRPC --> A
  A --> R
  A --> D
  A --> S
  W -. login .-> F
  M -. login .-> F
  A -. verify token .-> F
  W <-. WebRTC data, local .-> M
```

| Component      | Role                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------- |
| `apps/web`     | React SPA. Hosted on Cloudflare Pages, or served from the `web` Docker image.             |
| `apps/mobile`  | iOS and Android app (React Native + Expo). Adds mDNS LAN discovery and real device names. |
| `services/api` | The one backend: auth, devices, presence, pairing and sessions, signaling, transfers.     |
| Redis          | Presence (TTL), pairing codes (TTL), sessions (idle TTL), signaling pub/sub, rate limits. |
| MongoDB        | Users (with `tier`), devices, transfer item metadata.                                     |
| Object storage | Encrypted blobs for remote transfers and cloud drop. S3-compatible, or local disk.        |
| Firebase Auth  | Optional login. With `AUTH_PROVIDER=none` the system is anonymous-only.                   |
| API gateway    | Optional. With `AUTH_VERIFIER=gateway`, a gateway verifies tokens and the API trusts it.  |

Shared packages: `@clipboard/proto-gen` (contracts), `@clipboard/protocol` (pairing, sessions, device logic),
`@clipboard/crypto` (E2E encryption), `@clipboard/config` (limits and flags).

## Principles

- **The server is a coordinator, never a reader.** It introduces devices, relays signaling and stores
  ciphertext. All encryption and decryption happens on devices.
- **Stateless API.** Any instance can serve any request. Shared state is in Redis, and real-time events fan out
  across instances through Redis pub/sub. That's what lets it run on Cloud Run or any container platform.
- **Contracts are the source of truth.** Every RPC, document and cached value is a Protobuf message.
- **Self-hostable.** Firebase, GCS and Cloudflare are hosted-only choices behind interfaces.

## Why "same network" means "same public IP" on the web

A browser can't scan its LAN or read its hostname. So for the web app:

- **Discovery** goes through the server: devices online from the same public IP appear under "On this
  network".
- **Data** still stays local: WebRTC connects the two devices directly with host (LAN) candidates.

The mobile app can also discover peers with mDNS/Bonjour without the server, and reports its real device name.

## Real-time communication

ConnectRPC in browsers supports unary and server-streaming calls only. Every real-time flow (presence updates,
approval requests, session events, WebRTC signaling) is a server-streaming `Subscribe…` RPC plus unary `Send…` RPCs.

## Device identity

- Each client creates a device ID and a long-term key pair on first run, and keeps both on the device.
- Device info: type and OS from User-Agent and Client Hints (web) or Expo APIs (mobile). The public IP comes
  from the connection or from a trusted proxy header.
- Name: the real device name on mobile, a persistent random fruit name in browsers.

See [transfer-protocol.md](transfer-protocol.md) for the flows and [security.md](security.md) for the threat
model.
