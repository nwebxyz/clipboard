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

One simple page. No plans, no payments. The clickable mockup is [`design/home.html`](../../design/home.html).

```
┌ clipboard.now          Home  Contact  GitHub     [Log in] ┐
│ ┌ Session 7Q4-KX9 ──┐ ┌ In this session (2 of 3) ────────┐ │
│ │ ⬆ Drop anything   │ │ Kiwi · joined [Remove]  Lychee …  │ │
│ │ report.pdf  ✓     │ ├ On this network ─────────────────┤ │
│ │ Secret      ✓     │ │ Mango (this device)  Plum [Invite]│ │
│ │ [QR] link  [Copy] │ ├ My devices ──────────────────────┤ │
│ │ Ends in 9:12 [Extend]│ Sam's iPhone [Add] (or Log in)  │ │
│ │ [End session]     │ ├ Session activity ────────────────┤ │
│ └───────────────────┘ └──────────────────────────────────┘ │
│ What is clipboard.now? · Common questions                  │
└────────────────────────────────────────────────────────────┘
```

- **Session panel** (left, 1/3): a drop zone for files, text, a secret or the clipboard. Adding something opens
  the session (see [transfer protocol](../../docs/transfer-protocol.md)) and starts encrypting and uploading.
  Once open, it shows the session ID, the items with who sent each one, the session link and QR, the idle
  countdown with _Extend_, and _End session_.
- **In this session** (top of the right 2/3, only while someone has joined, been invited or asked to join):
  one collapsible row per member with _Remove_, listing the items that member sent to the sender (with
  _Download_, _Copy_ or _Reveal_, and upload progress); join requests with _Approve_ / _Reject_; and the device
  count against the sender's limit. The session panel lists only what the sender shares.
- **On this network**: other devices online from the same public IP, each with _Invite_.
- **My devices**: the user's own devices, each with _Add_. Logged out, a "Log in" prompt instead. Hidden
  entirely when login is off.
- **Session activity**: the session log, kept in memory and cleared when the session ends.
- **About and Q&A** below, then the footer. The header menu is Home, Contact and a GitHub link
  (`VITE_GITHUB_URL`; hidden when empty, and on mobile, where the menu is Home and Contact only).
- **Receiver page** (`/s/<session ID>#k=…`): waiting for approval, then "Connected to <sender>", the sender's
  items with _Download_, or _Reveal_ and _Copy_ for a secret, a drop zone that sends to the sender only, its own activity log, and
  _Leave session_.
- A session lives only in this tab's memory: warn before a reload or close ends it. Two tabs are two sessions.
- Each device shows its name, type and OS. Browsers can't read the hostname, so a browser device gets a random
  fruit name from `@clipboard/protocol`, kept in local storage.

## Owns

- UI, routing, client state, and the browser adapters for `@clipboard/protocol` and `@clipboard/crypto` (IndexedDB
  device key storage, Clipboard API, file reading).

## Must not

- Send plaintext content or keys to the API. Everything goes through `@clipboard/crypto` first.
- Talk to anything but `services/api` (plus Firebase Auth when login is on).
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

| Var                         | Notes                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `VITE_API_URL`              | Base URL of `services/api`                                                                       |
| `VITE_GITHUB_URL`           | GitHub link in header and footer; default `https://github.com/nwebxyz/clipboard`, empty hides it |
| `VITE_AUTH_PROVIDER`        | `firebase` or `none` (default). Match the API's `AUTH_PROVIDER`                                  |
| `VITE_FIREBASE_API_KEY`     | Needed when `VITE_AUTH_PROVIDER=firebase`                                                        |
| `VITE_FIREBASE_AUTH_DOMAIN` | Optional                                                                                         |
| `VITE_FIREBASE_PROJECT_ID`  | Optional                                                                                         |
| `VITE_FIREBASE_APP_ID`      | Optional                                                                                         |

## Conventions

- Sentence case in all UI text ("My devices", "On this network").
- Real-time updates (presence, invites, join requests, session events) use ConnectRPC server-streaming. Browsers can't do
  bidirectional streaming.
