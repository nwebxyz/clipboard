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
  D[(Database<br/>durable, login only)]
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
```

| Component      | Role                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ |
| `apps/web`     | React SPA. Hosted on Cloudflare Pages, or served from the `web` Docker image.              |
| `apps/mobile`  | iOS and Android app (React Native + Expo). Adds mDNS discovery and real device names.      |
| `services/api` | The one backend: auth, devices, presence, clipboards and membership, items, blob clean-up. |
| Redis          | Presence (TTL), clipboards and members (idle TTL), clipboard event pub/sub, rate limits.   |
| Database       | Users (with `tier`), devices and their long-term public keys. PostgreSQL or MongoDB.       |
| Object storage | Encrypted item blobs, deleted when their clipboard closes. S3-compatible, GCS or disk.     |
| Firebase Auth  | Optional login. With `AUTH_PROVIDER=none` the system is anonymous-only.                    |
| API gateway    | Optional. With `AUTH_VERIFIER=gateway`, a gateway verifies tokens and the API trusts it.   |

Shared packages: `@clipboard/proto-gen` (contracts), `@clipboard/protocol` (clipboards, membership, timing, device logic),
`@clipboard/crypto` (E2E encryption), `@clipboard/config` (limits and flags).

## Principles

- **The server is a coordinator, never a reader.** It introduces devices, relays clipboard events and public
  keys, and stores ciphertext until the clipboard closes. All encryption and decryption happens on devices.
- **Everything goes through the cloud.** Every item is uploaded as ciphertext; there's no device-to-device
  transfer.
- **Clipboards live in the owner's tab.** Keys exist only in tab memory, so two tabs are two owners, and closing or
  reloading the owner's tab ends its part: an empty clipboard closes, and one with members stays open for them
  to download until it times out. A signed-in user's other devices see the clipboard and join it while that tab is active.
  There's no offline delivery.
- **Stateless API.** Any instance can serve any request. Shared state is in Redis, and real-time events fan out
  across instances through Redis pub/sub. That's what lets it run on Cloud Run or any container platform.
- **Contracts are the source of truth.** Every RPC, document and cached value is a Protobuf message.
- **Self-hostable.** Firebase, GCS and Cloudflare are hosted-only choices behind interfaces.

## Why "same network" means "same public IP" on the web

A browser can't scan its LAN or read its hostname. So for the web app:

- **Discovery** goes through the server: devices online from the same public IP appear under "On this
  network".
- **Data** is uploaded as ciphertext like every other item. "On this network" is only for finding devices.

The mobile app can also discover peers with mDNS/Bonjour without the server, and reports its real device name.

## Real-time communication

ConnectRPC in browsers supports unary and server-streaming calls only. Each tab opens one server-streaming
`Subscribe` call that carries every real-time flow (presence, clipboard state, and later join requests and item
events); everything else is a unary call. One stream per tab keeps connections, heartbeats and Redis records to
one per tab. See [clipboards.md](clipboards.md).

## Device identity

- Each client creates a device secret and a long-term signing key pair on first run, and keeps both on the device.
  Its device ID is a hash of the secret. The secret goes with every call, so the API knows the device without
  storing anything for it. Only logged-in devices are stored.
- Device info: type and OS from User-Agent and Client Hints (web) or Expo APIs (mobile). The public IP comes
  from the connection or from a trusted proxy header.
- Name: the real device name on mobile, a persistent random fruit name in browsers.

See [devices.md](devices.md) for device identity and presence, [clipboards.md](clipboards.md) for clipboards and
the live stream, [transfer-protocol.md](transfer-protocol.md) for
the flows and [security.md](security.md) for the threat model.
