# @clipboard/protocol — transfer protocol logic

> Status: partly built. Built: clipboard codes and links, clipboard timing, state transitions, trusted devices,
> attempt limits, item headers, activity log entries, fruit names and device-info parsing. Waiting for the API: the
> code cool-down, clipboard limits and the API-side state machines. Each item under "Owns" says which it is.

## Purpose

The pure, platform-independent logic of how clipboard.now devices find each other, open and join a clipboard, and
send items.
One implementation shared by `apps/web`, `apps/mobile` and `services/api`, so every client behaves the same.

## Owns

- **Clipboard codes** — random generation, normalisation and validation of the public 6-character clipboard
  code (built), and the cool-down rule (`CLIPBOARD_CODE_COOLDOWN`; waiting for the API). See
  [the clipboard code](../../docs/transfer-protocol.md#the-clipboard-code) and the
  [wire format](../../docs/transfer-protocol.md#the-clipboard-code-and-link).
  - Alphabet: 32 symbols, Crockford base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`: the digits and capital letters
    without `I`, `L`, `O` and `U`). Input is normalised: case-insensitive, whitespace and `-` ignored, `O` read as `0`,
    `I` and `L` as `1`. Anything else, `U` included, is rejected, never half-accepted. The UI shows it as `ABC-DEF`;
    the canonical form is 6 characters with no separator.
  - Never sequential.
- **Clipboard link** (built) — `https://<host>/#<code>` (`clipboard.now/#7Q4-KX9`), also encoded as a QR code.
  Opening it is the same as typing the code. Build and parse helpers live here.
- **Join order** (not built here: the apps and the API run the steps in this order) — the joining device takes the
  owner's public key **before** it creates its own fresh key pair, sends a commitment to the key, takes the owner's
  random value, and only then reveals the key. The owner tab answers each entry once and checks the reveal against
  the commitment. That order is what keeps the 4-character confirmation code safe (see
  [what a dishonest server can try](../../docs/transfer-protocol.md#what-a-dishonest-server-can-try)); the code
  itself comes from `@clipboard/crypto`.
- **Unfinished attempts** (built) — without a click, an owner tab leaves at most 3 answered entries undecided per
  clipboard, and a joining tab takes part in one undecided attempt at a time across all clipboards. Only the tab's own user
  decides an attempt; an end the API reports doesn't (see
  [what each tab checks itself](../../docs/joining.md#what-each-tab-checks-itself)).
- **Trusted devices** (built) — when the owner device accepts a join between the account's devices by itself (it
  trusts the device, and the device's signature checks out), when it becomes a _Trust & accept_ request (otherwise),
  and when to warn (a known device's key changed). The check code of every join between the account's devices
  covers both long-term keys. Each device trusts the other only on its own user's click.
- **State machines** — the states and allowed transitions of a clipboard, of each member and of each item (see
  [transfer protocol](../../docs/transfer-protocol.md#states)). Built: the member and item transitions
  (`canMemberMove`, `canItemMove`). Waiting for the API: the clipboard, owner presence and clipboard code machines.
  - clipboard: `open → closed` (idle, max lifetime, by owner, owner's tab closed with no members, the owner was
    already gone and the last member left or was removed, from another device on the account); owner presence
    `active ⇄ inactive → gone` while open (gone: tab closed with members; members can only download).
  - member (`Member.Status`, the `stateDiagram-v2` in [joining.md](../../docs/joining.md#a-member-entry)):
    `invited → pending → joined`, then `joined → left | removed`. A code request or an own device's request starts
    at `pending`. An `invited` entry can end as `declined` or `cancelled`, and a `pending` one as `declined`,
    `rejected` (the owner said no to a code or own-device request) or `cancelled`. While the owner is inactive, new
    requests are refused with `REASON_OWNER_INACTIVE`.
  - clipboard code: `in use → cooling down → free`.
  - item: `uploading → ready | failed | cancelled`, then `ready → deleted` (by its uploader or the owner); every
    item goes when the clipboard closes.
  - Who approves: the invited device for "On this network", the owner for a code, link or QR request, nobody for
    a trusted own device, the owner (_Trust & accept_) for an own device not trusted yet. Only the owner invites. A device gets nothing before it's a member.
  - Who sees what: the owner sees every member and item; a member sees only the owner, the owner's items and its
    own. An account's devices see the clipboards the account owns, never other people's clipboards one of them
    joined.
- **Clipboard limits** (waiting for the API) — whether another member may join, from the owner's tier and
  `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES` (every member counts, own devices included; not the owner device), and whether a user may start or
  join another clipboard, from `LIMIT_<TIER>_MAX_CLIPBOARDS` (a clipboard several of the user's devices are in
  counts once).
- **Clipboard timing** (built) — when a clipboard is idle or past its maximum lifetime, given its open time, its
  activity (joins and items), extensions, and `CLIPBOARD_IDLE_TTL` / `CLIPBOARD_MAX_LIFETIME`. Pure functions of
  timestamps; callers own the clock and the timers.
- **Activity log entries** (built) — the event types of the per-device clipboard log, and which events an owner and a
  member each see. The log itself is kept by the client, in memory.
- **Item kinds and headers** (built: item headers) — file, text, image, secret; per-kind rules (e.g. secrets are
  never previewed in lists and a member fetches one once, then reveals or copies it from memory until the clipboard
  closes), and building the item header with its file name and text preview cut by code points. Pasting from the
  system clipboard isn't a kind: it produces a text, image or file item.
- **Device naming** (built) — the fruit-name fallback (`Mango`, `Kiwi`, `Plum`, …) used when the platform can't tell
  us a real name (always the case in browsers). Generated once per device and persisted by the client.
- **Device info parsing** (built) — device type (`desktop`, `mobile`, `tablet`, `watch`) and OS (macOS, Windows,
  Linux, Android, iOS, …) from User-Agent and Client Hints, into the `device.v1` proto messages.

## Must not

- Do I/O: no network, storage, timers that outlive a call, or DOM / React Native APIs. Callers inject those.
- Implement cryptography. Call `@clipboard/crypto`.
- Hard-code limits or TTLs. Read them from `@clipboard/config`.

## May depend on

`@clipboard/proto-gen`, `@clipboard/crypto`, `@clipboard/config`. Small pure libraries only (UA parsing is fine).

## Commands

```sh
yarn workspace @clipboard/protocol test        # vitest
yarn workspace @clipboard/protocol typecheck
```

## Conventions

- Every behaviour here is unit-tested; the protocol is the contract between independently released clients.
- When a flow changes, update [`docs/transfer-protocol.md`](../../docs/transfer-protocol.md) in the same PR.
