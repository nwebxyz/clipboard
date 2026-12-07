# @clipboard/protocol — transfer protocol logic

> Status: planned. This file defines the package; code arrives with the first transfer feature.

## Purpose

The pure, platform-independent logic of how clipboard.now devices find each other, pair, open a session and
transfer.
One implementation shared by `apps/web`, `apps/mobile` and `services/api`, so every client behaves the same.

## Owns

- **Pairing codes** — generation, normalisation and validation of the 6-character code.
  - Alphabet: digits + uppercase letters **without look-alikes** (no `0/O`, `1/I/L`). Input is case-insensitive
    and the UI may show it as `ABC-DEF`; the canonical form is 6 characters with no separator.
  - Codes are short-lived (TTL from `@clipboard/config`) and single-use. The server stores them in Redis.
- **QR payload** — the URL encoded in a QR code. Any key material goes in the URL **fragment** (`#…`), which
  browsers never send to a server. Build and parse helpers live here; crypto comes from `@clipboard/crypto`.
- **Session state machine** — the states and allowed transitions of a session and of each item in it (see
  [transfer protocol](../../docs/transfer-protocol.md#states)):
  - session: `requested → open | rejected | expired`, then `open → ended` (idle, max lifetime, by user, key
    lost). Sessions between a user's own devices start `open`.
  - item: `sending → completed | failed | cancelled`.
  - Who approves: the receiver for a device picked "On this network", the sender for a code or QR, nobody for
    "My devices". A receiver gets nothing before approval.
- **Session timing** — when a session is idle or past its maximum lifetime, given its open time, its item
  activity and `SESSION_IDLE_TTL` / `SESSION_MAX_LIFETIME`. Pure functions of timestamps; callers own the
  clock and the timers.
- **Transfer item kinds** — file, text, secret, clipboard; per-kind rules (e.g. secrets are never previewed in
  lists and are deleted on first read).
- **Device naming** — the fruit-name fallback (`Mango`, `Kiwi`, `Plum`, …) used when the platform can't tell us a
  real name (always the case in browsers). Generated once per device and persisted by the client.
- **Device info parsing** — device type (`desktop`, `mobile`, `tablet`, `watch`) and OS (macOS, Windows, Linux,
  Android, iOS, …) from User-Agent and Client Hints, into the `device.v1` proto messages.

## Must not

- Do I/O: no network, storage, timers that outlive a call, or DOM / React Native APIs. Callers inject those.
- Implement cryptography. Call `@clipboard/crypto`.
- Hard-code limits or TTLs. Read them from `@clipboard/config`.

## May depend on

`@clipboard/proto-gen`, `@clipboard/crypto`, `@clipboard/config`. Small pure libraries only (UA parsing is fine).

## Commands (planned)

```sh
yarn workspace @clipboard/protocol test        # vitest
yarn workspace @clipboard/protocol typecheck
```

## Conventions

- Every behaviour here is unit-tested; the protocol is the contract between independently released clients.
- When a flow changes, update [`docs/transfer-protocol.md`](../../docs/transfer-protocol.md) in the same PR.
