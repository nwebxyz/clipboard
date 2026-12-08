# @clipboard/protocol — transfer protocol logic

> Status: planned. This file defines the package; code arrives with the first transfer feature.

## Purpose

The pure, platform-independent logic of how clipboard.now devices find each other, open and join a session, and
send items.
One implementation shared by `apps/web`, `apps/mobile` and `services/api`, so every client behaves the same.

## Owns

- **Session IDs** — generation, normalisation and validation of the public 6-character session ID.
  - Alphabet: digits + uppercase letters **without look-alikes** (no `0/O`, `1/I/L`). Input is case-insensitive
    and the UI shows it as `ABC-DEF`; the canonical form is 6 characters with no separator. Not a secret.
- **Session link** — `/s/<session ID>#k=<link secret>`, also encoded as a QR code. The link secret goes in the
  URL **fragment** (`#…`), which browsers never send to a server. Build and parse helpers live here; crypto
  comes from `@clipboard/crypto`.
- **State machines** — the states and allowed transitions of a session, of each member and of each item (see
  [transfer protocol](../../docs/transfer-protocol.md#states)):
  - session: `open → ended` (idle, max lifetime, by sender, sender's tab closed).
  - member: `invited | requested → joined | declined | rejected | expired`, then `joined → left | removed`.
  - item: `uploading → ready | failed | cancelled`, then `ready → deleted` at session end.
  - Who approves: the receiver for an invite "On this network", the sender for a link or QR request, nobody for
    "My devices". A device gets nothing before it's a member.
  - Who sees what: the sender sees every member and item; a receiver sees only the sender, the sender's items
    and its own.
- **Session limits** — whether another receiver may join, from the sender's tier and
  `LIMIT_<TIER>_SESSION_MAX_DEVICES`.
- **Session timing** — when a session is idle or past its maximum lifetime, given its open time, its activity
  (joins and items), extensions, and `SESSION_IDLE_TTL` / `SESSION_MAX_LIFETIME`. Pure functions of timestamps;
  callers own the clock and the timers.
- **Activity log entries** — the event types of the per-device session log, and which events a sender and a
  receiver each see. The log itself is kept by the client, in memory.
- **Item kinds** — file, text, secret, clipboard; per-kind rules (e.g. secrets are never previewed in lists and
  a receiver fetches one once, then reveals or copies it from memory until the
  session ends).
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
