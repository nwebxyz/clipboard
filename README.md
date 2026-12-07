# clipboard.now

Send a file, a piece of text, a password or your clipboard to another device, whether it's next to you or on
the other side of the world. **End-to-end encrypted**: the server never sees what you send.

clipboard.now is a product of [NWEB](https://nweb.xyz), built with [Retask](https://retask.work).

> **Status:** early development. The repository is being set up and is not open source yet; a license will be
> announced when it opens.

## Features

- **Local transfer**: send to devices on the same network. The data goes directly between the devices, never
  through the cloud, with no size limit.
- **Remote transfer**: send anywhere using a 6-character code or a QR code. The sender approves before the
  receiver gets anything.
- **Sessions**: once two devices are connected and approved, both can keep sending files, text and secrets
  back and forth without new codes or approvals. A session closes after 10 minutes without a transfer.
- **Cloud drop** (logged in): upload something now, download it later from any of your devices. Items expire
  automatically.
- **My devices**: see and manage every device you've logged in on.
- **On this network**: see other devices on the same network, with their type and OS, so you know who you're
  sending to.
- **Works without an account**: anonymous users get local and code/QR transfers. Login is optional, and
  self-hosters can turn it off completely.

## Limits

All limits are configurable. Suggested values for the hosted service:

| Tier         | Local transfer | Remote transfer | Stored item lifetime                |
| ------------ | -------------- | --------------- | ----------------------------------- |
| Anonymous    | unlimited      | 10 MB           | deleted on download, at most 1 hour |
| Free         | unlimited      | 100 MB          | 2 hours                             |
| Paid (later) | unlimited      | 1 TB            | 2 days                              |

Self-hosted defaults: **unlimited sizes**, 2-day lifetime (anonymous items: deleted on download, at most
1 hour). See [docs/configuration.md](docs/configuration.md).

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

| Path                                       | What it is                                   |
| ------------------------------------------ | -------------------------------------------- |
| [`apps/web`](apps/web)                     | React web app (Cloudflare Pages or Docker)   |
| [`apps/mobile`](apps/mobile)               | iOS and Android app (React Native + Expo)    |
| [`services/api`](services/api)             | ConnectRPC backend (TypeScript)              |
| [`packages/proto`](packages/proto)         | Protobuf 3 contracts, the source of truth    |
| [`packages/proto-gen`](packages/proto-gen) | Generated TypeScript from the contracts      |
| [`packages/protocol`](packages/protocol)   | Pairing, sessions, approval and device logic |
| [`packages/crypto`](packages/crypto)       | End-to-end encryption                        |
| [`packages/config`](packages/config)       | Limits, tiers and feature flags              |
| [`.ci`](.ci)                               | CI/CD scripts used by GitHub Actions         |
| [`docs`](docs)                             | Architecture, protocol, security, operations |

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
