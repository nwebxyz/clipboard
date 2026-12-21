# clipboard.now

An online clipboard: send a file, a piece of text, a password or an image to another device, whether it's next to
you or on the other side of the world. **End-to-end encrypted**: the server never sees what you send.

It's made for moving things quickly, not for keeping them. Open the page, drop, send, done: no account and nothing
to install. **Nothing is kept**: everything is deleted as soon as its clipboard closes, and a clipboard lasts 24
hours at most. If the server ever misses a deletion, the storage deletes anything left 2 days after it was
uploaded.

clipboard.now is a product of [NWEB](https://nweb.xyz), built with [Retask](https://retask.work).

> **Status:** early development. The repository is being set up and is not open source yet; a license will be
> announced when it opens.

## End-to-end encrypted

clipboard.now assumes the network, the API and the storage can all be read, or are run by someone you don't know.
Everything is encrypted on your device before it leaves, and only the devices you send to can decrypt it.

|                            | Sees                                       | Never sees                         |
| -------------------------- | ------------------------------------------ | ---------------------------------- |
| The network                | Encrypted traffic to the API               | Content, file names, keys          |
| The API (and its operator) | Devices, IPs, item kinds, sizes and timing | Content, file names, keys, secrets |
| Storage                    | Encrypted blobs and their sizes            | Content, file names, keys          |

- **Keys never leave your devices.** Every item gets its own key, wrapped only to the devices meant to read it.
- **Don't take our word for it.** The code is open, and you can run the whole service yourself.

Details and limits: [Security model](docs/security.md).

## Features

- **Drop first, choose later**: drop or paste files, text, images or a secret. It's encrypted on your device and
  starts uploading right away, while you pick who gets it.
- **Clipboards**: everything you add goes into a live clipboard with its own 6-character code. Invite devices on
  your network, or share the code, link or QR code with anyone. You approve each person who uses them. On another
  device, type the code under "Receive".
- **Private by design**: each member sees only you and what you share, and can send things back to you alone.
- **On this network**: see other devices on the same network, with their type and OS, so you know who you're
  inviting.
- **My devices** (logged in): every clipboard you start shows on all your devices, and they join it on their own.
  Have several clipboards open at once, and close any of them from any device.
- **Short-lived**: a clipboard closes after 10 minutes without activity (you can extend it) or after 24 hours, and
  everything in it is deleted from storage right away. Storage rules delete anything missed 2 days after upload
  ([details](docs/items.md#deleting-blobs-on-time)). A clipboard lives only in the browser tab that started it.
- **Works without an account**: anonymous users get one clipboard at a time, "On this network", codes and links.
  Login is optional, and self-hosters can turn it off completely.

## Limits

All limits are configurable. Suggested values for the hosted service:

| Tier         | Max item size | Devices per clipboard | Clipboards at once |
| ------------ | ------------- | --------------------- | ------------------ |
| Anonymous    | 10 MB         | 3                     | 1                  |
| Free         | 100 MB        | 10                    | 10                 |
| Paid (later) | 10 GB         | 1000                  | 100                |

Self-hosted defaults: items of up to 10 GB (the largest item), and **no limit** on devices per clipboard or
clipboards at once, except one clipboard at a time for anonymous users. Items are kept until their clipboard closes.
See [docs/configuration.md](docs/configuration.md).

## Quick start

Requirements: Node 26+, Docker. Yarn 4 is stored in the repo, so any `yarn` command uses the right version.
Node 26 ships without Yarn or corepack: if `yarn` isn't found, run `npm install -g yarn` once (any version
works), or prefix every command with `npx` (`npx yarn install`).

```sh
yarn install
yarn codegen               # generate TypeScript from the protobuf contracts
docker compose up -d       # Redis for local development (--profile postgres adds PostgreSQL, for login)
```

Running the whole app with one command (`docker compose --profile app up`) arrives with the first release. See
[docs/self-hosting.md](docs/self-hosting.md).

### Try the web app

On its own, the web app runs on an in-tab demo: a mock of the API with fake devices that join, invite and send, so
nothing leaves your browser and Docker isn't needed. After `yarn install` and `yarn codegen`:

```sh
yarn workspace @clipboard/web dev   # http://localhost:5173
```

You're logged in as Sam; open `/?user=anonymous` to try it logged out. What the fake devices do, the codes to type
under "Receive" and the other URL parameters are in [the demo](apps/web/README.md#the-demo).

To run it against the API, with Redis up (`docker compose up -d`), in two terminals:

```sh
yarn workspace @clipboard/api dev                                     # http://localhost:8080
VITE_API_URL=http://localhost:8080 yarn workspace @clipboard/web dev  # http://localhost:5173
```

No `.env` is needed: the defaults run anonymous-only (no login, no database) and keep blobs on disk, in
`services/api/data/blobs` (gitignored). The API serves them itself through signed URLs, and makes up a new signing
secret at each start, so download links from before a restart stop working; set `STORAGE_DISK_SIGNING_SECRET` in
`.env` to keep them. To change a default, `cp .env.sample .env`: the API reads it, and so does the web app (set
`VITE_API_URL` there instead of on the command line). Every setting is in
[docs/configuration.md](docs/configuration.md).

## Repository map

| Path                                       | What it is                                      |
| ------------------------------------------ | ----------------------------------------------- |
| [`apps/web`](apps/web)                     | React web app (Cloudflare Pages or Docker)      |
| [`apps/mobile`](apps/mobile)               | iOS and Android app (React Native + Expo)       |
| [`services/api`](services/api)             | ConnectRPC backend (TypeScript)                 |
| [`packages/proto`](packages/proto)         | Protobuf 3 contracts, the source of truth       |
| [`packages/proto-gen`](packages/proto-gen) | Generated TypeScript from the contracts         |
| [`packages/protocol`](packages/protocol)   | Clipboards, membership, timing and device logic |
| [`packages/crypto`](packages/crypto)       | End-to-end encryption                           |
| [`packages/config`](packages/config)       | Limits, tiers and feature flags                 |
| [`e2e`](e2e)                               | Browser smoke tests against the real API        |
| [`.ci`](.ci)                               | CI/CD scripts used by GitHub Actions            |
| [`docs`](docs)                             | Architecture, protocol, security, operations    |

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
