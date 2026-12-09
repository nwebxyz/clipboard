# @clipboard/protocol — transfer protocol logic

> Status: planned. This file defines the package; code arrives with the first transfer feature.

## Purpose

The pure, platform-independent logic of how clipboard.now devices find each other, open and join a clipboard, and
send items.
One implementation shared by `apps/web`, `apps/mobile` and `services/api`, so every client behaves the same.

## Owns

- **Clipboard codes** — generation, normalisation and validation of the 6-character clipboard code, and its
  split into two halves: the first locates the clipboard (the API sees it), the second is the PAKE password (the
  API never receives it). See [the code](../../docs/transfer-protocol.md#the-code).
  - Alphabet: digits + uppercase letters **without look-alikes** (no `0/O`, `1/I/L`). Input is case-insensitive
    and the UI shows it as `ABC-DEF`; the canonical form is 6 characters with no separator.
  - The failed-attempt limit is a fixed protocol constant, not configuration.
- **Clipboard link** — `/c/<first half>#c=<second half>&k=<link secret>`, also encoded as a QR code. Only the
  code's first half is in the path; its second half and the link secret go in the URL **fragment** (`#…`), which
  browsers never send to a server. Build and parse helpers live here; crypto comes
  from `@clipboard/crypto`.
- **State machines** — the states and allowed transitions of a clipboard, of each member and of each item (see
  [transfer protocol](../../docs/transfer-protocol.md#states)):
  - clipboard: `open → closed` (idle, max lifetime, by owner, owner's tab closed, from another device on the
    account); owner presence `active ⇄ inactive` while open.
  - member: `invited | requested → joined | declined | rejected | expired`, then `joined → left | removed`; an
    own device whose owner is inactive is `waiting → joined`.
  - item: `uploading → ready | failed | cancelled`, then `ready → deleted` when the clipboard closes.
  - Who approves: the invited device for "On this network", the owner for a code, link or QR request, nobody for
    "My devices". Only the owner invites. A device gets nothing before it's a member.
  - Who sees what: the owner sees every member and item; a member sees only the owner, the owner's items and its
    own. An account's devices see the clipboards the account owns, never other people's clipboards one of them
    joined.
- **Clipboard limits** — whether another member may join, from the owner's tier and
  `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES` (every member counts, own devices included; not the owner device), and whether a user may start or
  join another clipboard, from `LIMIT_<TIER>_MAX_CLIPBOARDS` (a clipboard several of the user's devices are in
  counts once).
- **Clipboard timing** — when a clipboard is idle or past its maximum lifetime, given its open time, its activity
  (joins and items), extensions, and `CLIPBOARD_IDLE_TTL` / `CLIPBOARD_MAX_LIFETIME`. Pure functions of
  timestamps; callers own the clock and the timers.
- **Activity log entries** — the event types of the per-device clipboard log, and which events an owner and a
  member each see. The log itself is kept by the client, in memory.
- **Item kinds** — file, text, image, secret; per-kind rules (e.g. secrets are never previewed in lists and a
  member fetches one once, then reveals or copies it from memory until the clipboard closes). Pasting from the
  system clipboard isn't a kind: it produces a text, image or file item.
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
