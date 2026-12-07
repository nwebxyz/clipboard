# @clipboard/web — web app

> Status: planned. This file defines the app; code arrives with the first UI feature.

## Purpose

The clipboard.now web app: a single-page React app where anyone, anonymous or logged in, sees nearby and
registered devices and sends files, text, secrets or their clipboard to them.

- Hosted: deployed to **Cloudflare Pages**. Hosted deploy config lives outside this repo, so don't add
  `wrangler.toml`, `_redirects` or deploy scripts here.
- Self-hosted: built into static files and served by the `web` target of the root [`Dockerfile`](../../Dockerfile).

## Stack (planned)

Vite + React + TypeScript, React Router, a component library (MUI by default, following other NWEB frontends),
Vitest + Testing Library. ConnectRPC client: `@connectrpc/connect-web` with `@clipboard/proto-gen`.

## Home page (MVP)

One simple page. No plans, no payments.

```
┌ clipboard.now ───────────────────────────── [Log in] ┐
│ My devices                                            │
│  ▾ 💻 Mango · macOS · desktop            [remove]     │
│      report.pdf   sending…   00:42        [delete]    │
│  ▸ 📱 Tan's iPhone · iOS · mobile        [remove]     │
│ On this network                                       │
│    🖥  Kiwi · Windows · desktop          [send ▸]     │
│    📱  Plum · Android · mobile           [send ▸]     │
│ [ Send with code / QR ]                               │
└───────────────────────────────────────────────────────┘
```

- **My devices** (logged-in only): every device registered to the user. Each device can be removed. Each one is
  a collapsible row, open by default, listing its waiting and sending items with elapsed time and a delete
  action.
- **On this network**: other devices currently online from the same public IP, as the server sees it.
- **Send with code / QR**: remote transfer. The receiver enters the 6-character code or scans the QR code, and
  the sender approves before the receiver gets anything.
- **Open session**: once a session is open (see [transfer protocol](../../docs/transfer-protocol.md)), show
  who you're connected to (name, type, OS), the items sent and received both ways, the idle time left, a way to
  send another item, and an _End session_ button. The session key lives in memory only; warn before a reload
  or close ends an open session.
- Each device shows its name, type and OS. Browsers can't read the hostname, so a browser device gets a random
  fruit name from `@clipboard/protocol`, kept in local storage.

## Owns

- UI, routing, client state, and the browser adapters for `@clipboard/protocol` and `@clipboard/crypto` (WebRTC,
  IndexedDB key storage, Clipboard API, file reading).

## Must not

- Send plaintext content or keys to the API. Everything goes through `@clipboard/crypto` first.
- Talk to anything but `services/api` (plus Firebase Auth when login is on, and STUN for WebRTC).
- Hard-code limits. The API enforces them and returns a clear error, which the app shows.
- Fetch its configuration from the API. Configuration comes only from `VITE_*` env vars at build time.
- Show login UI unless `VITE_AUTH_PROVIDER=firebase` and all `VITE_FIREBASE_*` values are set.

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol`, `@clipboard/crypto`, `@clipboard/config` (types and public
defaults only).

## Commands (planned)

```sh
yarn workspace @clipboard/web dev
yarn workspace @clipboard/web build      # → dist/
yarn workspace @clipboard/web test
```

## Env vars (planned)

| Var                         | Notes                                                           |
| --------------------------- | --------------------------------------------------------------- |
| `VITE_API_URL`              | Base URL of `services/api`                                      |
| `VITE_AUTH_PROVIDER`        | `firebase` or `none` (default). Match the API's `AUTH_PROVIDER` |
| `VITE_FIREBASE_API_KEY`     | Needed when `VITE_AUTH_PROVIDER=firebase`                       |
| `VITE_FIREBASE_AUTH_DOMAIN` | Optional                                                        |
| `VITE_FIREBASE_PROJECT_ID`  | Optional                                                        |
| `VITE_FIREBASE_APP_ID`      | Optional                                                        |

## Conventions

- Sentence case in all UI text ("My devices", "On this network").
- Real-time updates (presence, approvals, signaling) use ConnectRPC server-streaming. Browsers can't do
  bidirectional streaming.
