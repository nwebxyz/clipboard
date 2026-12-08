# clipboard.now

Send a file, a piece of text, a password or your clipboard to another device, whether it's next to you or on
the other side of the world. **End-to-end encrypted**: the server never sees what you send.

clipboard.now is a product of [NWEB](https://nweb.xyz), built with [Retask](https://retask.work).

> **Status:** early development. The repository is being set up and is not open source yet; a license will be
> announced when it opens.

## Features

- **Drop first, choose later**: drop files, text, a secret or your clipboard. It's encrypted on your device and
  starts uploading right away, while you pick who gets it.
- **Sessions**: everything you add goes into a live session with its own ID. Invite devices on your network or
  your own devices, or share the session link or QR code with anyone. You approve each person who uses the link.
- **Private by design**: each receiver sees only you and what you share, and can send things back to you alone.
- **On this network**: see other devices on the same network, with their type and OS, so you know who you're
  inviting.
- **My devices** (logged in): add any of your devices to a session without approval.
- **Short-lived**: a session ends after 10 minutes without activity (you can extend it) or after 24 hours, and
  everything in it is deleted. Sessions live only in your browser tab.
- **Works without an account**: anonymous users get "On this network" and session links. Login is optional, and
  self-hosters can turn it off completely.

## Limits

All limits are configurable. Suggested values for the hosted service:

| Tier         | Max item size | Devices per session |
| ------------ | ------------- | ------------------- |
| Anonymous    | 10 MB         | 3                   |
| Free         | 100 MB        | 10                  |
| Paid (later) | 1 TB          | 1000                |

Self-hosted defaults: **unlimited**. Items are kept until their session ends. See
[docs/configuration.md](docs/configuration.md).

## Quick start

Requirements: Node 26+, Docker. Yarn 4 is stored in the repo, so any `yarn` command uses the right version.
Node 26 ships without Yarn or corepack: if `yarn` isn't found, run `npm install -g yarn` once (any version
works), or prefix every command with `npx` (`npx yarn install`).

```sh
yarn install
yarn codegen               # generate TypeScript from the protobuf contracts
docker compose up -d       # Redis, MongoDB and S3 storage (RustFS) for local development
```

Running the whole app with one command (`docker compose --profile app up`) arrives with the first release. See
[docs/self-hosting.md](docs/self-hosting.md).

## Repository map

| Path                                       | What it is                                    |
| ------------------------------------------ | --------------------------------------------- |
| [`apps/web`](apps/web)                     | React web app (Cloudflare Pages or Docker)    |
| [`apps/mobile`](apps/mobile)               | iOS and Android app (React Native + Expo)     |
| [`services/api`](services/api)             | ConnectRPC backend (TypeScript)               |
| [`packages/proto`](packages/proto)         | Protobuf 3 contracts, the source of truth     |
| [`packages/proto-gen`](packages/proto-gen) | Generated TypeScript from the contracts       |
| [`packages/protocol`](packages/protocol)   | Sessions, membership, timing and device logic |
| [`packages/crypto`](packages/crypto)       | End-to-end encryption                         |
| [`packages/config`](packages/config)       | Limits, tiers and feature flags               |
| [`.ci`](.ci)                               | CI/CD scripts used by GitHub Actions          |
| [`docs`](docs)                             | Architecture, protocol, security, operations  |

## Documentation

- [Architecture](docs/architecture.md)
- [Transfer protocol](docs/transfer-protocol.md)
- [Security model](docs/security.md)
- [Configuration](docs/configuration.md)
- [Self-hosting](docs/self-hosting.md)
- [Deployment and CI/CD](docs/deployment.md)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities privately, as described in
[SECURITY.md](SECURITY.md).
