# @clipboard/mobile — iOS and Android app

> Status: not started. Placeholder so the structure and intent are recorded.

## Purpose

Native clipboard.now apps for **iOS and Android**, built with **React Native + Expo** inside this Yarn workspace.

## Why native matters here

A native app can do what the browser can't:

- **True local discovery** with mDNS / Bonjour, so devices on the same Wi-Fi find each other without the
  server. Discovery only: items are still uploaded encrypted, like everywhere else.
- The **real device name** instead of a fruit name.
- The OS **share sheet**, clipboard access and background transfers.

## Owns

- Mobile UI and the React Native adapters for `@clipboard/protocol` and `@clipboard/crypto`: secure
  key storage, mDNS discovery, device info (Expo APIs).

## Must not

- Re-implement protocol or crypto logic. Reuse the shared packages, so all clients stay compatible.
- Send plaintext content or keys to the API.
- Persist a clipboard key. It lives in memory only; if the OS kills the app, its clipboards close (as owner) or
  it leaves them (as member).

## May depend on

`@clipboard/proto-gen`, `@clipboard/protocol`, `@clipboard/crypto`, `@clipboard/config`.

## Commands (planned)

```sh
yarn workspace @clipboard/mobile start     # Expo dev server
yarn workspace @clipboard/mobile ios
yarn workspace @clipboard/mobile android
```

## Conventions

- Metro needs `nodeLinker: node-modules` (set in the root `.yarnrc.yml`). Don't switch the repo to PnP.
- ConnectRPC client: `@connectrpc/connect-web` (fetch-based) works in React Native. Check streaming support
  before relying on it.
- Sentence case in all UI text, the same group names as the web app.
