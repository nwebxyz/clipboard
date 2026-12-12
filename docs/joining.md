# Joining a clipboard

> **Status:** the contracts exist (`clipboard.clipboard.v1`, in [packages/proto](../packages/proto/CLAUDE.md));
> the API and clients aren't built yet. The product rules are in
> [transfer-protocol.md](transfer-protocol.md#joining); this document is how the API and clients carry them out.

How a device gets into a clipboard: an invite on this network, the code (or link, or QR), or one of the account's
own devices. It builds on [clipboards.md](clipboards.md) (the stream, the owner tab) and [devices.md](devices.md)
(device identity, presence). Items, wrapped keys and downloads come next.

## Summary

- **One way in, three ways to start it.** Every join is a **member entry** on the clipboard that goes from waiting
  to joined. An invite, a code and an own device differ only in who approves and whether a signature comes with
  the key.
- **One membership per device.** A device is in a clipboard at most once, through one tab. Its other tabs see
  "Open in another tab". The API refuses a second join from the same device.
- **The order of the key exchange is fixed:** the joining tab gets the owner's public key first, then commits to a
  fresh key of its own (`RequestJoin`), the owner tab answers with a random value (`AnswerJoin`), and only then does
  the joining tab reveal the key (`RevealJoin`). The check code is computed on both devices from the **clipboard
  ID**, both keys and that random value; the API never sends it. A dishonest server has to fix its fake keys before
  it can see the codes ([why](transfer-protocol.md#what-a-dishonest-server-can-try)).
- **The tabs count unfinished attempts.** Without a click, an owner tab leaves at most 3 answered requests undecided
  per clipboard, and a joining tab takes part in one undecided attempt at a time across all clipboards.
- **Each tab gets its own view.** The owner tab sees every member and every waiting join. A member sees only the
  owner and itself: not the other members, nor how many there are.
- **The API doesn't know about trust.** Trusted own devices join without a click because the owner tab's own code
  accepts them after checking the signature. To the API it's the same `AcceptJoin` as a person pressing _Approve_.
- **Waiting joins are bounded.** Each clipboard holds at most `CLIPBOARD_MAX_PENDING` of them, a waiting join counts
  against the joining tab's clipboard limit, and lookups and requests are rate-limited per public IP.

## What each store holds

```mermaid
flowchart LR
  subgraph Tab["In the tab (memory only)"]
    CK["clipboard key pair<br/>a fresh one per join"]
  end
  subgraph Device["On the device"]
    TL["trusted devices list<br/>(public keys only)"]
    SK["long-term signing key"]
  end
  subgraph Redis["Redis (ephemeral)"]
    C["ClipboardRecord"]
    M["MemberRecord<br/>one per member entry,<br/>in a hash per clipboard"]
    P["PresenceRecord<br/>one per open stream"]
  end
  M -. "clipboard" .-> C
  M -. "stream_id" .-> P
  CK -. "public key only" .-> M
  SK -. "signs the clipboard key" .-> M
```

| Where                   | What                                                            | Who writes it | How long                                              |
| ----------------------- | --------------------------------------------------------------- | ------------- | ----------------------------------------------------- |
| Tab memory              | The member's clipboard key pair                                 | The client    | Until the tab leaves or the clipboard closes          |
| Device storage          | The trusted devices list (from [transfer-protocol.md][trusted]) | The client    | Until the user removes an entry or logs out           |
| Redis `MemberRecord`    | Device, tab, public key, signature, how it came in, status, IP  | The API       | With its clipboard; an ended entry for `PRESENCE_TTL` |
| Redis `ClipboardRecord` | Gains the owner's signature on its clipboard key (account only) | The API       | Unchanged                                             |

The API never stores a private key or a content key, never decides whether a device is trusted, and writes
nothing about joining to MongoDB.

[trusted]: transfer-protocol.md#my-devices-trusted-devices-join-automatically

## A member entry

```mermaid
stateDiagram-v2
  [*] --> invited: InviteDevice (owner)
  invited --> pending: RequestJoin (the invited tab commits to its key)
  [*] --> pending: RequestJoin (code, or own device)
  pending --> joined: AcceptJoin (the approving side)
  invited --> declined: DeclineJoin (invited device)
  pending --> declined: DeclineJoin (invited device)
  pending --> rejected: DeclineJoin (owner, code or own device)
  invited --> cancelled: DeclineJoin (owner withdraws the invite)
  pending --> cancelled: DeclineJoin (the owner withdraws an invite, or the requester gives up), or the owner is gone
  joined --> left: LeaveClipboards (member tab)
  joined --> removed: RemoveMember (owner)
  declined --> [*]: after PRESENCE_TTL
  rejected --> [*]: after PRESENCE_TTL
  cancelled --> [*]: after PRESENCE_TTL
  left --> [*]: after PRESENCE_TTL
  removed --> [*]: after PRESENCE_TTL
```

| `Via`     | Starts with                                     | Who calls `AcceptJoin`                                                                                                   | Check code shown                 |
| --------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `INVITE`  | `InviteDevice` from the owner tab               | The **invited** tab (_Accept_); the owner tab then sends keys only after _Let in_                                        | Yes                              |
| `CODE`    | `RequestJoin` after a lookup                    | The **owner** tab (_Approve_)                                                                                            | Yes                              |
| `ACCOUNT` | `RequestJoin` from one of the account's devices | The **owner** tab: by itself if the device signed its key at `RevealJoin` and the owner trusts it, else _Trust & accept_ | Unless accepted by its signature |

An own device signs its key only when it trusts the owner device, and the owner accepts it by itself only when that
signature checks out against its own trusted list (see [My devices](#my-devices)).

- **A pending entry goes through three steps** before anyone can approve it, shown by the fields that are set:
  `key_commitment` (the joining tab committed, `RequestJoin`), `owner_nonce` (the owner tab answered, `AnswerJoin`)
  and `public_key` (the joining tab revealed, `RevealJoin`). The check code exists only after the reveal, and
  `AcceptJoin` before it is refused. Both tabs take these steps by themselves.
- **The API works out `Via`**, the client never states it: an open invite for the caller's device makes it
  `INVITE`; a clipboard on the caller's own account makes it `ACCOUNT`; anything else is `CODE`.
- **Ended entries stay for `PRESENCE_TTL`**, so every tab that should see it gets at least one snapshot with
  "declined" or "left" and can write it in its log. Then the API deletes the entry. The log is built on each device
  from these snapshots and its own actions; nothing else is sent for it.
- **Only joined members count** toward "2 of 10 devices" and the tier limit. `AcceptJoin` on a full clipboard is
  refused with `REASON_FULL`, and so are `InviteDevice` and `RequestJoin` while it's full (an automatic join is a
  `RequestJoin`).
- **A device joining is activity:** `AcceptJoin` resets the idle timer. A request alone doesn't.
- **Owner inactive:** new requests and accepts are refused with `REASON_OWNER_INACTIVE`, and waiting entries stay.
  **Owner gone:** every waiting entry is cancelled, since nobody can approve or wrap keys any more. When the last
  member then leaves or is removed, the clipboard closes at once (`CLOSE_REASON_OWNER_LEFT`): nobody is left in it.
- **A rejection doesn't stick.** A device whose entry ended can request again at once, as a new entry; the ended
  one stays beside it until it's deleted. A member that reloaded rejoins this way. Per-IP rate limits and
  `CLIPBOARD_MAX_PENDING` bound it, and the owner can press _New code_: a code join must carry the **current** code,
  so anyone who looked up the old one is stopped. An own device that was rejected **never asks again by itself** for
  that clipboard, only when its user asks, so the owner isn't asked every minute.
- **A tab that died without leaving** (a mobile browser discarding a background tab) doesn't lock its device out.
  When another tab of the device asks to join and the holding stream is no longer open, the old entry ends (left, or
  cancelled if it was waiting) and the new request goes on. While the holding stream is open, the answer is "Open
  in another tab".
- **The clipboard closes:** every entry goes with it. A tab that was waiting shows "expired" because the clipboard
  is closed, not from a status of its own.

## Who sees what

Each tab's stream gets its own view of each clipboard, built by the API when it sends the snapshot.

| The tab is                                                | `viewer`    | `members`                                        | Also                                      |
| --------------------------------------------------------- | ----------- | ------------------------------------------------ | ----------------------------------------- |
| The owner tab                                             | `OWNER`     | Every entry, waiting and ended included, with IP | Counts its `JOINED` entries for "2 of 10" |
| A member tab (invited, waiting, joined or recently ended) | `MEMBER`    | Its own device's entries only                    | The owner                                 |
| Another tab of a member's or owner's device               | `OTHER_TAB` | None                                             | Shows "Open in another tab"               |
| A signed-in tab, account clipboard not joined             | `NONE`      | None                                             | `owner_key_signature`, to join with       |

- **Members never see each other.** A member can send to the owner only (see [keys](transfer-protocol.md#keys)),
  so it has no use for another member's key or device, and doesn't get them.
- **The requester's public IP goes to the owner only** (`Member.public_ip`). The web app doesn't show it yet; it's
  there for the owner to tell a request from the same network from one from elsewhere. No other tab ever gets
  another device's IP.

## Inviting a device on this network

```mermaid
sequenceDiagram
  participant O as Owner tab
  participant A as API
  participant M as Invited device (its tabs)
  O->>A: InviteDevice(stream_id, clipboard_id, device_id)
  Note over A: Owner tab? Device online from the same network?<br/>Not in the clipboard already? Under CLIPBOARD_MAX_PENDING?
  A-->>O: Clipboard (Kiwi: invited)
  A-->>M: Event: clipboard (viewer MEMBER, its entry invited) to every tab of the device
  Note over M: The first tab the user sees it in:<br/>creates a fresh clipboard key pair
  M->>A: RequestJoin(stream_id, clipboard_id, key_commitment)
  Note over A: The invite turns pending, held by this tab
  A-->>M: Other tabs of the device: viewer OTHER_TAB
  A-->>O: Clipboard (Kiwi: pending, commitment)
  O->>A: AnswerJoin(stream_id, clipboard_id, member_id, owner_nonce)
  A-->>M: Clipboard (owner_nonce)
  M->>A: RevealJoin(stream_id, clipboard_id, member_id, public key)
  A-->>O: Clipboard (Kiwi: pending, public key)
  Note over O: Checks the key against the commitment it answered
  Note over O,M: Both show the check code (K7Q2)
  M->>A: AcceptJoin(stream_id, clipboard_id, member_id)
  A-->>O: Clipboard (Kiwi: joined)
  A-->>M: Clipboard (joined)
  Note over O: "Kiwi accepted · check code K7Q2" · Let in
  Note over O: Wraps every item's content key to Kiwi (items)
```

- **The invite goes to the device, the membership to one tab.** Every open tab of the invited device gets it; the
  first one to send its commitment holds it, and the others switch to "Open in another tab". A tab sends its commitment when
  the invite is first on screen in it, not while hidden in the background.
- **A tab that opens later still gets the invite:** every stream of the invited device gets the clipboards with an
  invited entry for it, including streams opened or reconnected after `InviteDevice`. An invite ends (cancelled)
  when the invited device has had no open stream for `PRESENCE_TTL`, so it doesn't hold a waiting slot forever.
- `InviteDevice` counts toward `RATE_LIMIT_JOINS_PER_IP` of the owner tab's IP, so a device that declined can't be
  invited again and again.
- `InviteDevice` checks the target is online from the owner tab's public IP (the same `/64` for IPv6), using the
  presence records. It never accepts a device the owner couldn't see under "On this network".
- **The owner lets an accepted device in.** Only the invited device calls `AcceptJoin`, so the API alone decides that
  it accepted. The owner tab wraps no key to it until its user presses _Let in_ on "Kiwi accepted · check code K7Q2".
  That's the owner's side of the check; without it, a dishonest server could report a fake acceptance. _Let in_ is
  not an API call.
- An invite doesn't show the number or kinds of items: the mockup doesn't use it (see [items.md](items.md)).

## Joining with the code, link or QR

```mermaid
sequenceDiagram
  participant M as Joining tab
  participant A as API
  participant O as Owner tab
  M->>A: LookupClipboard(stream_id, "7Q4KX9")
  A-->>M: Clipboard (owner, owner public key, viewer NONE), or REASON_CLOSED / not_found
  Note over M: Shows who it would ask: "Mango · macOS · Chrome"
  Note over M: Creates a fresh clipboard key pair
  M->>A: RequestJoin(stream_id, clipboard_id, key_commitment, code)
  Note over A: Still the current code? Owner active? One entry per device? Under CLIPBOARD_MAX_PENDING?<br/>Under the joining tab's clipboard limit?
  A-->>M: Clipboard (viewer MEMBER, pending)
  A-->>O: Clipboard (Lychee: pending, commitment, IP)
  O->>A: AnswerJoin(stream_id, clipboard_id, member_id, owner_nonce)
  A-->>M: Clipboard (owner_nonce)
  M->>A: RevealJoin(stream_id, clipboard_id, member_id, public key)
  A-->>O: Clipboard (Lychee: pending, public key)
  Note over O,M: Both show the check code (9HXW)
  O->>A: AcceptJoin(stream_id, clipboard_id, member_id)
  A-->>M: Clipboard (joined)
```

- `LookupClipboard` takes the code as typed; the API uppercases it and drops the dash. It returns the same
  `Clipboard` message with only what a stranger may see: ID, code, owner device, owner public key, state and the
  device count. It doesn't add the tab to anything.
- **_New code_ doesn't disturb a waiting join.** The check code is made from the clipboard ID, which never
  changes, so both screens still match.
- Several devices can use the same code at once, each approved separately, up to `CLIPBOARD_MAX_PENDING` waiting.

## My devices

A signed-in tab already gets the account's clipboards on its stream (with `on_account`, from
[clipboards.md](clipboards.md)), now with `viewer: NONE` and the owner's signature on its clipboard key.

```mermaid
sequenceDiagram
  participant D as My device (a tab)
  participant A as API
  participant O as Owner tab (my other device)
  A-->>D: Event: clipboard (viewer NONE, owner key + owner_key_signature)
  Note over D: Owner device on my trusted list? Check its signature
  Note over D: Creates a fresh clipboard key pair<br/>(signs it with its long-term key only if it trusts the owner device)
  D->>A: RequestJoin(stream_id, clipboard_id, key_commitment)
  Note over A: Same account → Via ACCOUNT
  A-->>O: Clipboard (Work MacBook: pending, commitment)
  O->>A: AnswerJoin(stream_id, clipboard_id, member_id, owner_nonce)
  A-->>D: Clipboard (owner_nonce)
  D->>A: RevealJoin(stream_id, clipboard_id, member_id, public key[, key_signature])
  Note over D: key_signature only if it trusts the owner device
  A-->>O: Clipboard (Work MacBook: pending, public key[, signature])
  alt signed, the owner device trusts it and the signature checks out
    O->>A: AcceptJoin (no click)
  else signed, but the signature doesn't check out against the trusted key
    Note over O: Treated as a changed key: a warning, no AcceptJoin by itself
  else no signature, or not trusted yet
    Note over O,D: Both show the check code, made with both long-term signing keys too
    Note over O: "New device: Work MacBook" · Trust & accept / Reject
    Note over D: "Waiting for Mango to trust this device" · Trust Mango
    O->>A: AcceptJoin (after "Trust this device?")
    Note over O,D: Each adds the other's long-term key to its trusted list<br/>when its own user presses Trust
  end
  A-->>D: Clipboard (joined)
```

- **Every tab of my device sees the clipboard; one joins.** They all try, and the first `RequestJoin` wins. The
  others are refused with `REASON_JOINED_ON_ANOTHER_TAB` and show "Open in another tab".
- **Owner inactive:** `RequestJoin` is refused with `REASON_OWNER_INACTIVE`. The tab shows "Open clipboard.now on
  <owner device> so this device can join" and tries again when the owner is active.
- **A device that doesn't trust the owner device** still requests, but **without its signature**. It signs its
  key only for an owner device that's on its trusted list with an unchanged key, and whose signature checked out.
  The owner treats an own device's request with no signature as not trusted, even if it trusts that device: both
  show the check code and the owner uses _Trust & accept_ or _Reject_. Why: the owner can't otherwise tell that the
  device doesn't trust it yet. If it accepted on the signature alone and showed no code, the device's _Trust <owner
  device>_ would have nothing to compare, and could end up trusting a key the server put in the device list.
- **The check code** of such a join also covers both devices' long-term signing keys, taken from the account's
  device list (or the trusted list, for a device already trusted), so a key the server swapped there shows as two
  different codes. Each device trusts the other's key only when its own user presses: _Trust & accept_ on the
  owner, _Trust <owner device>_ on the new device.
- **A server that drops the signature** only turns the join into a manual check with the code. On the owner, like
  any join checked by code, it counts toward the limit until its user decides. The device can't see that its
  signature was dropped, so its own attempt still counts as checked by signature (it checked the owner's).
- **A changed key** (the trusted list has another long-term key for that device ID) shows the warning from
  [transfer-protocol.md][trusted] on the device that notices, and that device doesn't join or accept by itself. A
  signature that doesn't check out against the trusted key is treated the same way.

### The signatures

- **The owner's**, sent once with `CreateClipboard` when the tab is signed in, kept on the clipboard as
  `owner_key_signature`:
  `Sign(owner device signing key, "clipboard.now owner key v1" ‖ owner device ID ‖ owner clipboard public key)`.
  It can't cover the clipboard ID, which the API makes only after `CreateClipboard`. It doesn't need to: the
  clipboard key pair is fresh for each clipboard, and a replayed old key is useless to the API, which never has
  its private key. Still, a tab joins by itself under only one clipboard ID per owner key, for as long as it's
  open. A clipboard that shows an owner key the tab is already deciding on, or has started any join with, under
  another ID (a replay) waits for a click. The tab holds the key from the moment it starts deciding, so replays
  that arrive together can't all pass, and it keeps holding it after that join ends.
- **A member's**, sent with `RevealJoin` for an own-device join to an owner device it trusts:
  `Sign(device signing key, "clipboard.now member key v1" ‖ clipboard ID ‖ device ID ‖ member clipboard public key)`.
- The algorithm is the device's `signing_algorithm` from its `Device`; the public key to check against comes
  from the trusted list, never from the API. The exact byte layout is in the
  [wire format](transfer-protocol.md#wire-format-and-test-vectors), and its test vectors are in
  [`packages/crypto/vectors/v1.json`](../packages/crypto/vectors/v1.json).
- **The clipboard ID, not the code,** in the member's signature, so _New code_ doesn't break it. The check code
  uses the ID the same way:

```
check code = first 20 bits of SHA-256("clipboard.now confirm v1" ‖ clipboard ID ‖ owner public key ‖ member public key ‖
             owner nonce [‖ owner device signing key ‖ member device signing key]),
             shown as 4 characters in the clipboard code's alphabet
commitment = SHA-256("clipboard.now commit v1" ‖ clipboard ID ‖ member public key)
```

The signing keys in brackets are added only for an own-device join whose devices don't trust each other yet.

## What each tab checks itself

The API can't be trusted with any of this, so the tabs do it, whatever the snapshots say:

- **The owner tab answers each entry once**, with 32 fresh random bytes, and keeps the commitment it answered and
  the value it sent. It computes the check code from those, never from what a later snapshot shows.
- **It checks the revealed key** against the commitment it kept. A mismatch is never approved: the row shows a warning
  and the owner tab rejects it.
- **It wraps keys only to a key it approved:** the revealed key of an entry its user approved (code), let in
  (invite) or trusted (_Trust & accept_), or whose signature it checked against its trusted list (a trusted own
  device). A member the API shows as joined with any other key, or that it never approved, gets nothing.
- **It answers by itself only while fewer than 3 answered entries in the clipboard are undecided:** still waiting, or
  ended without its user approving, rejecting or letting them in (an end the API reports doesn't count as a
  decision). Past that, each new request shows _Show check code_ and is answered on that click.
- **A joining tab uses the owner key it received** and the random value it received, and never changes them during an
  attempt.
- **A joining tab runs one attempt at a time without a click, across all clipboards**, because the API names the
  clipboards and could make up new ones. An attempt stops counting once the tab's user acts on it (accept, decline,
  cancel, trust); one the API ends keeps counting. Past that, an invite or a new own device's card shows _Show check
  code_ and runs the exchange on that click. A code, link or QR join starts with a click and is never retried by
  itself. Joins checked by signatures don't count.

Why these limits: a dishonest server could otherwise start attempts, see whether the codes would match, and drop
them, until one does. With them it gets about 3 chances in a million before a person has to click ([the walk-through](transfer-protocol.md#what-a-dishonest-server-can-try)).

## Leaving and removing

```mermaid
sequenceDiagram
  participant M as Member tab
  participant A as API
  participant O as Owner tab
  alt the member leaves (or closes its tab)
    M->>A: LeaveClipboards(stream_id, [clipboard_id])
    A-->>O: Clipboard (Kiwi: left)
  else the owner removes it
    O->>A: RemoveMember(stream_id, clipboard_id, member_id)
    A-->>M: Clipboard (its entry removed)
    A-->>O: Clipboard (Kiwi: removed)
  end
  Note over M: Deletes its keys and log for the clipboard
  Note over A: No more download URLs for that device
```

- A member leaving uses the existing `LeaveClipboards`, the same call a closing tab makes.
- A member whose stream drops without leaving shows as **inactive** to the owner (`MemberState`), the same as an
  owner. It stays a member and catches up when its stream is back.

## Keeping anonymous tabs from flooding the API

Following the rule in [CLAUDE.md](../CLAUDE.md): everything an anonymous tab can make the API store here is capped
per stream or per public IP, and expires.

| Action                             | What it stores                  | Bounded by                                                                                  |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------- |
| `LookupClipboard`                  | Nothing                         | `RATE_LIMIT_LOOKUPS_PER_IP`; needs an open stream                                           |
| `RequestJoin`                      | One `MemberRecord` (~600 bytes) | `RATE_LIMIT_JOINS_PER_IP`; `CLIPBOARD_MAX_PENDING` per clipboard; the tab's clipboard limit |
| Requesting and giving up in a loop | Ended entries                   | They count toward `CLIPBOARD_MAX_PENDING` until deleted after `PRESENCE_TTL`                |
| `AnswerJoin`, `RevealJoin`         | Fields on an existing entry     | The entry's own bounds; each is set once                                                    |
| `InviteDevice`                     | One `MemberRecord`              | Owner tab only, a device on the same network; `CLIPBOARD_MAX_PENDING`                       |
| Anything in MongoDB                | **Nothing.** Never              |                                                                                             |

- **A waiting join counts as a clipboard for the joining tab.** An anonymous tab is in at most
  `LIMIT_ANONYMOUS_MAX_CLIPBOARDS` clipboards, owned, joined or waiting ("You're already in a clipboard"), so it can
  hold at most one waiting join.
- **An invite doesn't count until the invited tab accepts.** Nobody else can use up a device's limit by inviting
  it: `InviteDevice` doesn't check the target's limit, and sending the key (which happens without a click) doesn't
  count either. The limit is checked at `AcceptJoin`; at the limit the invited tab gets `REASON_CLIPBOARD_LIMIT`, and
  the invite asks it to log in or leave its clipboard first.
- **A clipboard's member hash is bounded:** at most `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES` joined plus
  `CLIPBOARD_MAX_PENDING` waiting or recently ended, and it goes with the clipboard. Where the device limit is
  `unlimited` (the open-source default), joined entries are bounded by `RATE_LIMIT_JOINS_PER_IP` over the
  clipboard's lifetime, and by the owner approving each one.
- **Guessing codes.** About a billion codes; a lookup per IP is limited by `RATE_LIMIT_LOOKUPS_PER_IP`, and a hit
  only lets the guesser ask, which the owner sees and can reject.
- **Spamming an owner** with requests from many IPs fills `CLIPBOARD_MAX_PENDING` and no more; further requests get
  `REASON_TOO_MANY_REQUESTS` until the owner rejects some or they're cancelled. The owner can also press _New code_,
  which stops every request that doesn't carry the new code.

### Configuration (lands with the API code, not with the contracts)

| Variable                    | Open-source default | Suggested hosted value | What it does                                                   |
| --------------------------- | ------------------- | ---------------------- | -------------------------------------------------------------- |
| `RATE_LIMIT_LOOKUPS_PER_IP` | `30/1m`             | `30/1m`                | Code lookups per public IP                                     |
| `RATE_LIMIT_JOINS_PER_IP`   | `60/1h`             | `60/1h`                | Join requests per public IP                                    |
| `CLIPBOARD_MAX_PENDING`     | `20`                | `20`                   | Waiting (and recently ended) join entries a clipboard can hold |

## Errors the client acts on

| Case                                          | Code                  | Reason                                          | The client                                                       |
| --------------------------------------------- | --------------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| Too many lookups or requests                  | `resource_exhausted`  | none                                            | Backs off and retries                                            |
| The code is unknown                           | `not_found`           | none                                            | "No clipboard with this code"                                    |
| The code or clipboard has closed              | `failed_precondition` | `ClipboardError` `REASON_CLOSED`                | "This clipboard has closed. Ask for a new code."                 |
| The clipboard is full                         | `resource_exhausted`  | `ClipboardError` `REASON_FULL`                  | "This clipboard is full"                                         |
| The owner is inactive (or gone)               | `failed_precondition` | `ClipboardError` `REASON_OWNER_INACTIVE`        | "Open clipboard.now on <owner device> so this device can join"   |
| Another tab of this device is in it           | `already_exists`      | `ClipboardError` `REASON_JOINED_ON_ANOTHER_TAB` | "Open in another tab"                                            |
| Too many waiting joins on this clipboard      | `resource_exhausted`  | `ClipboardError` `REASON_TOO_MANY_REQUESTS`     | "Too many requests to join. Try again later."                    |
| The invited device isn't on this network now  | `failed_precondition` | `ClipboardError` `REASON_NOT_ON_NETWORK`        | Removes it from "On this network"                                |
| At the joining tab's clipboard limit          | `resource_exhausted`  | `ClipboardError` `REASON_CLIPBOARD_LIMIT`       | "You're already in a clipboard" (anonymous) or the limit message |
| A step out of order (answer, reveal, accept)  | `failed_precondition` | none                                            | Refreshes the clipboard                                          |
| The revealed key doesn't match the commitment | `invalid_argument`    | none                                            | Starts again only when the user asks                             |
| Not the side that may do this                 | `permission_denied`   | none                                            | Hides the action                                                 |

## Contracts

```
packages/proto/clipboard/clipboard/v1/
  clipboard.proto       Member (Via, Status) and MemberRecord (Redis), next to Clipboard, which gains members,
                        owner_key_signature and viewer (Viewer); ClipboardRecord gains owner_key_signature
  errors.proto          ClipboardError gains FULL, OWNER_INACTIVE, JOINED_ON_ANOTHER_TAB, TOO_MANY_REQUESTS,
                        NOT_ON_NETWORK
  public_service.proto  PublicClipboardService gains the six RPCs below; CreateClipboardRequest gains
                        optional owner_key_signature
```

| Service                  | RPC               | Request → response                     | Who may call                                       |
| ------------------------ | ----------------- | -------------------------------------- | -------------------------------------------------- |
| `PublicClipboardService` | `LookupClipboard` | `LookupClipboardRequest` → `Clipboard` | Any tab with an open stream                        |
| `PublicClipboardService` | `RequestJoin`     | `RequestJoinRequest` → `Clipboard`     | Any tab; refused for the owner device              |
| `PublicClipboardService` | `AnswerJoin`      | `AnswerJoinRequest` → `Clipboard`      | The owner tab, once per entry                      |
| `PublicClipboardService` | `RevealJoin`      | `RevealJoinRequest` → `Clipboard`      | The tab holding the entry, after the answer        |
| `PublicClipboardService` | `InviteDevice`    | `InviteDeviceRequest` → `Clipboard`    | The owner tab                                      |
| `PublicClipboardService` | `AcceptJoin`      | `AcceptJoinRequest` → `Clipboard`      | The approving side (table above)                   |
| `PublicClipboardService` | `DeclineJoin`     | `DeclineJoinRequest` → `Clipboard`     | Either side, while the entry is invited or pending |
| `PublicClipboardService` | `RemoveMember`    | `RemoveMemberRequest` → `Clipboard`    | The owner tab, for a joined member                 |

- Every request carries the caller's `stream_id` (one of its own tabs, as in [clipboards.md](clipboards.md)) and,
  except `LookupClipboard`, the `clipboard_id`. `LookupClipboardRequest` has the `code`; `RequestJoinRequest` has
  `key_commitment`, `key_algorithm` and `optional string code` (the current code, for a code join);
  `AnswerJoinRequest` has a `member_id` and the `owner_nonce`; `RevealJoinRequest` has a `member_id`, the
  `public_key` and `optional bytes key_signature`; `InviteDeviceRequest` has the target `device_id`; the rest have a
  `member_id`.
- `Member`: `id`, `device_id`, `DeviceInfo info`, `public_key`, `key_algorithm`, `optional bytes key_signature`,
  `Via via` (invite, code, account), `Status status` (invited, pending, joined, declined, rejected, cancelled, left,
  removed), `MemberState state` (active, inactive, gone), `optional string public_ip` (owner's view only),
  `created_at`, `joined_at` (unset until joined), `ended_at` (unset until it ends), `key_commitment` and
  `owner_nonce`.
- `MemberRecord` (Redis, never returned): the `Member` fields with `public_ip` always set, plus `clipboard_id`,
  `stream_id` (the tab holding it, empty while only invited), `optional string user_id` and `updated_at`.
- `Clipboard` gains `repeated Member members`, `optional bytes owner_key_signature` and
  `Viewer viewer` (owner, member, other tab, none).

## Coming next

- **Items** are in [items.md](items.md), including the owner wrapping existing items' keys for a new member. An
  invite doesn't show the number or kinds of items: the mockup doesn't use it.
