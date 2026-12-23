# Joining a clipboard

> **Status:** the contracts exist (`clipboard.clipboard.v1`, in [packages/proto](../packages/proto/CLAUDE.md)).
> The web client and its in-tab mock implement this, and so does the API: the lookup, invites, the three steps,
> accepting, declining and removing, and the close sweep ending invites whose device went offline. The product rules are in
> [transfer-protocol.md](transfer-protocol.md#joining); this document is how the API and clients carry them out.

How a device gets into a clipboard: an invite on this network, the code (or link, or QR), or one of the account's
own devices. It builds on [clipboards.md](clipboards.md) (the stream, the owner tab) and [devices.md](devices.md)
(device identity, presence). Items, wrapped keys and downloads are in [items.md](items.md).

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
- **No tab counts attempts.** The owner tab answers every request at once, and invites and own devices start by
  themselves. The API's waiting limit is the only bound, so a dishonest server can retry
  ([what that allows](#what-each-tab-checks-itself)).
- **Each tab gets its own view.** The owner tab sees every member and every waiting join. A member sees only the
  owner and itself: not the other members, nor how many there are.
- **The API doesn't know about trust.** Trusted own devices join without a click because the owner tab's own code
  accepts them after checking the signature. To the API it's the same `AcceptJoin` as a person pressing _Approve_.
- **An own device trusts the API to join.** A signed-in device joins every clipboard the API shows as owned by
  another device of the account by itself; the owner tab is the side that checks before it sends any key
  ([my devices](#my-devices)).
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

| Where                   | What                                                                            | Who writes it | How long                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------- |
| Tab memory              | The member's clipboard key pair                                                 | The client    | Until the tab leaves or the clipboard closes                                                               |
| Device storage          | The trusted devices list (from [transfer-protocol.md][trusted])                 | The client    | Until the user removes an entry, the account's device list no longer has that device, or the user logs out |
| Redis `MemberRecord`    | Device, tab, public key, signature, how it came in, status, IP                  | The API       | With its clipboard; an ended entry for `PRESENCE_TTL`                                                      |
| Redis `ClipboardRecord` | Gains the owner's signature on its clipboard key (account only)                 | The API       | Unchanged                                                                                                  |
| Redis device index      | IDs of the open clipboards a device has an entry in                             | The API       | Until the clipboard closes or the device's entries are deleted                                             |
| Redis open-invite index | Invites still waiting for a tab, by when their device was last confirmed online | The API       | Until the invite is taken, ends or its clipboard closes                                                    |

The API never stores a private key or a content key, never decides whether a device is trusted, and writes
nothing about joining to the database.

- **The device index** is a sorted set of clipboard IDs per device, by each clipboard's maximum close time, so the
  key expires with its last clipboard. `InviteDevice` adds the invited device and `RequestJoin` the joining one. A
  tab that opens its stream reads it to get its device's invites and the clipboards another of its tabs is in
  ("Open in another tab"). Plain IDs, like the other indexes ([proto rule 8](../packages/proto/CLAUDE.md)).
- **The open-invite index** is one sorted set of the invites no tab holds yet, scored by when the invited device was
  last confirmed online. The close sweep checks the entries last confirmed more than `PRESENCE_TTL / 2` ago: a
  device that's online gets its score moved to now, and an invite whose device was last confirmed online more than
  `1.5 × PRESENCE_TTL` ago is cancelled. An online device is confirmed at least every `PRESENCE_TTL / 2`, so an
  invite ends between `PRESENCE_TTL` and `1.5 × PRESENCE_TTL` after its device went offline, and a reload never ends
  one. An entry goes when its invite is taken (`RequestJoin`), ends, or its clipboard closes.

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

| `Via`     | Starts with                                                                 | Who calls `AcceptJoin`                                                                                            | Check code shown                                                                         |
| --------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `INVITE`  | `InviteDevice` from the owner tab                                           | The **invited** tab (_Accept_); the owner tab then sends keys only after _Let in_                                 | Yes                                                                                      |
| `CODE`    | `RequestJoin` after a lookup                                                | The **owner** tab (_Approve_)                                                                                     | Yes                                                                                      |
| `ACCOUNT` | `RequestJoin` from one of the account's devices, by itself or with the code | The **owner** tab: by itself if it trusts the device and the device's signature checks out, else _Trust & accept_ | On both sides, in normal weight, for every own-device join, also when accepted by itself |

- **A pending entry goes through three steps** before anyone can approve it, shown by the fields that are set:
  `key_commitment` (the joining tab committed, `RequestJoin`), `owner_nonce` (the owner tab answered, `AnswerJoin`)
  and `public_key` (the joining tab revealed, `RevealJoin`). The check code exists only after the reveal, and
  `AcceptJoin` before it is refused. Both tabs take these steps by themselves.
- **The API works out `Via`**, the client never states it: an open invite for the caller's device makes it
  `INVITE`; a clipboard on the caller's own account makes it `ACCOUNT`; anything else is `CODE`.
- **Ended entries stay for `PRESENCE_TTL`**, so every tab that should see it gets at least one snapshot with
  "declined" or "left" and can write it in its log. Then the API deletes the entry: snapshots leave it out from
  then on, and the clipboard's next write deletes it, with no timer. The owner tab sees it go at its next check (each
  `PRESENCE_TTL / 3`, see [clipboards.md](clipboards.md#the-owner-active-inactive-gone)). The log is built on each
  device from these snapshots and its own actions; nothing else is sent for it.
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
  so anyone who looked up the old one is stopped. A rejected own device **doesn't ask again by itself** while that
  tab is open; a reload or another tab may ask once more. Its user can still join with the code. So the owner isn't
  asked every minute.
- **A tab that died without leaving** (a mobile browser discarding a background tab) doesn't lock its device out.
  When another tab of the device asks to join and the holding stream is no longer open, the old entry ends (left, or
  cancelled if it was waiting) and the new request goes on. While the holding stream is open, the answer is "Open
  in another tab".
- **The clipboard closes:** every entry goes with it. A tab that was waiting shows "This clipboard closed before
  Mango let you in. Ask for a new code." because the clipboard is closed, not from a status of its own. The card stays
  until its user dismisses it.

## Who sees what

Each tab's stream gets its own view of each clipboard, built by the API when it sends the snapshot.

| The tab is                                                | `viewer`    | `members`                                        | Also                                      |
| --------------------------------------------------------- | ----------- | ------------------------------------------------ | ----------------------------------------- |
| The owner tab                                             | `OWNER`     | Every entry, waiting and ended included, with IP | Counts its `JOINED` entries for "2 of 10" |
| A member tab (invited, waiting, joined or recently ended) | `MEMBER`    | Its own device's entries only                    | The owner                                 |
| Another tab of a member's or owner's device               | `OTHER_TAB` | None                                             | Shows "Open in another tab"               |
| A signed-in tab, account clipboard not joined             | `NONE`      | None                                             | `owner_key_signature`, for the key check  |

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

- **The invite goes to the device, the membership to one tab.** Every open tab of the invited device gets it; the first
  one to send its commitment holds it, and the others switch to "Open in another tab". A tab sends its commitment when
  the invite is first on screen in it, not while hidden in the background.
- **A tab that opens later still gets the invite:** every stream of the invited device gets the clipboards with an
  invited entry for it, including streams opened or reconnected after `InviteDevice` (from the device index). An
  invite ends (cancelled) when the invited device has had no open stream for `PRESENCE_TTL`, so it doesn't hold a
  waiting slot forever (from the open-invite index, by the close sweep).
- `InviteDevice` counts toward `RATE_LIMIT_JOINS_PER_IP` of the owner tab's IP, so a device that declined can't be
  invited again and again. It counts once the call is known to come from the owner tab, refused or not.
- `InviteDevice` checks the target is online from the owner tab's public IP (the same `/64` for IPv6), using the
  presence records. It never accepts a device the owner couldn't see under "On this network".
- **The owner lets an accepted device in.** Only the invited device calls `AcceptJoin`, so the API alone decides that
  it accepted. The owner tab wraps no key to it until its user presses _Let in_ on "Kiwi accepted · check code K7Q2".
  That's the owner's side of the check; without it, a dishonest server could report a fake acceptance. _Let in_ is
  not an API call. The check code stays shown on the owner's row until _Let in_. The invited device keeps it
  after _Accept_ until the first of the owner's items opens there: the owner tab wraps keys only to a device it let
  in, so that's how the invited tab knows. While the owner has shared nothing, the code stays, and the card says
  "You accepted. Waiting for Mango to let you in". It can send something back meanwhile: a device let into a clipboard
  with nothing in it can't tell that it's in, and the owner tab shows what a device sent only once it let it in.
- **A refused _Accept_** (the clipboard is full, the owner is inactive, or the invited tab is at its clipboard limit)
  shows on the invite's card, with the code still shown, and _Accept_ can be pressed again.
- **The API's checks in the diagrams' notes are a list, not an order.** Inviting a device already in the clipboard
  (invited, waiting or joined) changes nothing and returns the clipboard.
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

- `LookupClipboard` takes the code as typed and reads it as [the wire format](transfer-protocol.md#the-clipboard-code-and-link)
  says (case, whitespace and dashes don't matter, `O` is `0`, `I` and `L` are `1`); input that can't be a code is
  `invalid_argument`. It returns the same
  `Clipboard` message with only what a stranger may see: ID, code, owner device, owner public key, the owner's
  state, the state and the device limit (`max_devices`), not how many devices are in it. It doesn't add the tab to
  anything.
- **The check code goes once the device has joined** a code join: it's shown on both screens only while the join
  waits.
- **_New code_ doesn't disturb a waiting join.** The check code is made from the clipboard ID, which never
  changes, so both screens still match.
- Several devices can use the same code at once, each approved separately, up to `CLIPBOARD_MAX_PENDING` waiting.

## My devices

A signed-in tab already gets the account's clipboards on its stream (with `on_account`, from
[clipboards.md](clipboards.md)), now with `viewer: NONE` and the owner's signature on its clipboard key.

**The joining side trusts the API.** A signed-in device joins by itself every open clipboard the API shows as owned
by another device of the account, whether or not it trusts that device, and always signs its key. It doesn't check
the owner's signature unless it trusts the owner device, and it never adds the owner device to its trusted list.
Joining gets it the list of items, nothing more: nothing downloads or reveals by itself. The owner side is the one
that checks: it sends keys only to a device on its trusted list whose signature checks out, or one its user pressed
_Trust & accept_ for. What a dishonest API can do with this is in [security.md](security.md#threat-model).

```mermaid
sequenceDiagram
  participant D as My device (a tab)
  participant A as API
  participant O as Owner tab (my other device)
  A-->>D: Event: clipboard (viewer NONE, owner key + owner_key_signature)
  Note over D: Owner device on my trusted list with another key, or its signature doesn't check out<br/>against the trusted key? A warning, and no join by itself. Otherwise it joins.
  Note over D: Creates a fresh clipboard key pair, signs it with its long-term key
  D->>A: RequestJoin(stream_id, clipboard_id, key_commitment)
  Note over A: Same account → Via ACCOUNT
  A-->>O: Clipboard (Work MacBook: pending, commitment)
  O->>A: AnswerJoin(stream_id, clipboard_id, member_id, owner_nonce)
  A-->>D: Clipboard (owner_nonce)
  D->>A: RevealJoin(stream_id, clipboard_id, member_id, public key, key_signature)
  A-->>O: Clipboard (Work MacBook: pending, public key, signature)
  Note over O,D: Both show the check code, made with both long-term signing keys too
  alt the owner device trusts it and the signature checks out
    O->>A: AcceptJoin (no click)
  else signed, but the signature doesn't check out against the trusted key
    Note over O: Treated as a changed key: a warning, no AcceptJoin by itself
  else not trusted yet, or no signature
    Note over O: "New device: Work MacBook" · Trust & accept / Reject
    Note over D: "Waiting for Mango to trust this device"
    O->>A: AcceptJoin (after "Trust this device?")
    Note over O: Adds Work MacBook's long-term key to its trusted list
  end
  A-->>D: Clipboard (joined)
  Note over O,D: Both keep showing the check code for as long as the clipboard is open
```

- **Every tab of my device sees the clipboard; one joins.** They all try, and the first `RequestJoin` wins. The
  others are refused with `REASON_JOINED_ON_ANOTHER_TAB` and show "Open in another tab".
- **Owner inactive:** `RequestJoin` is refused with `REASON_OWNER_INACTIVE`. The tab shows "Open clipboard.now on
  <owner device> so this device can join" and tries again when the owner is active.
- **The check code covers both long-term signing keys** in every own-device join, taken from the trusted list for a
  device already trusted, else from the account's device list, so a key the server swapped there shows as two
  different codes.
- **Only the owner's user trusts.** A device's trusted list grows only through its own user's _Trust & accept_, on
  a device that joins a clipboard it owns. Joining never adds the owner device. So two devices each press _Trust &
  accept_ once, the first time each owns a clipboard the other joins.
- **Both show the check code for every own-device join**, in normal weight, also when the owner accepted by itself,
  and keep showing it after joining, for as long as the clipboard is open: on the owner's row for that device and on
  the device's card. It's what the owner compares in the _Trust & accept_ pop-up. The owner can't tell whether the
  device trusts it.
- **A changed key** (the trusted list has another long-term key for that device ID) shows the warning from
  [transfer-protocol.md][trusted] on the device that notices, and that device doesn't join or accept by itself. A
  signature that doesn't check out against the trusted key is treated the same way: the owner's on the joining
  device, the member's on the owner. A missing signature only means the owner doesn't accept by itself: it shows the
  device as a new one, with the check code, and no warning.
- **A join that ended** (rejected, cancelled, refused by the API, or a request that didn't get through) doesn't join by
  itself again; you can still join with the code. Neither does a card with the changed-key warning. Only waiting for an
  inactive owner starts again by itself.
- **Typing the code**, or opening the link or QR, of a clipboard the tab's stream shows as the account's, owned by
  another of its devices, goes the own-device way: the signature is sent, both sides show the code made with the
  signing keys, and the owner accepts by itself if it trusts the device, else _Trust & accept_. A changed-key
  warning stays on the card. The tab tells such a clipboard by its own stream's view, not by the lookup, so a lying
  device list only makes the two codes differ.

### The signatures

- **The owner's**, sent once with `CreateClipboard` when the tab is signed in, kept on the clipboard as
  `owner_key_signature`:
  `Sign(owner device signing key, "clipboard.now owner key v1" ‖ owner device ID ‖ owner clipboard public key)`.
  It can't cover the clipboard ID, which the API makes only after `CreateClipboard`; the clipboard key pair is fresh
  for each clipboard, so the key itself ties it to one clipboard. Only a device that trusts the owner device checks
  it (see "A changed key" above). A device that doesn't trust it joins without checking it.
- **A member's**, sent with `RevealJoin` for an own-device join:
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

The signing keys in brackets are added for every own-device join, whether or not the two devices trust each other.

## What each tab checks itself

The API can't be trusted with any of this, so the tabs do it, whatever the snapshots say:

- **The owner tab answers each entry once**, with 32 fresh random bytes, and keeps the commitment it answered and
  the value it sent. It computes the check code from those, never from what a later snapshot shows.
- **It checks the revealed key** against the commitment it kept. A mismatch is never approved: the row shows a warning
  and the owner tab rejects it.
- **It wraps keys only to a key it approved:** the revealed key of an entry its user approved (code), let in
  (invite) or trusted (_Trust & accept_), or whose signature it checked against its trusted list (a trusted own
  device). A member the API shows as joined with any other key, or that it never approved, gets nothing.
- **A joining tab trusts the API about the account's clipboards**, with one check: an owner device on its trusted
  list must be listed with the trusted key and have signed the clipboard key with it, else the card shows the
  changed-key warning and nothing starts by itself. Whether a code join goes the own-device way comes from its own
  stream's view.
- **A joining tab uses the owner key it received** and the random value it received, and never changes them during an
  attempt.
- **Nobody counts attempts.** The owner tab answers every request by itself, at once, and a joining tab starts every
  invite and own-device join by itself. A code, link or QR join starts with a click and is never retried by itself.
  The API's waiting limit (`CLIPBOARD_MAX_PENDING`) is the only bound.

What that leaves a dishonest server: the commitment stops it from choosing a fake key that makes both codes match,
but not from retrying. It can drop an attempt and start another, and each try is a fresh chance of about 1 in a
million. About a million tries make a match likely, which a server could manage while a clipboard is open (up to 24
hours). See [the walk-through](transfer-protocol.md#what-a-dishonest-server-can-try).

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

| Action                             | What it stores                                                       | Bounded by                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `LookupClipboard`                  | Nothing                                                              | `RATE_LIMIT_LOOKUPS_PER_IP`; needs an open stream                                                |
| `RequestJoin`                      | One `MemberRecord` (~600 bytes), a device index entry                | `RATE_LIMIT_JOINS_PER_IP`; `CLIPBOARD_MAX_PENDING` per clipboard; the tab's clipboard limit      |
| Requesting and giving up in a loop | Ended entries                                                        | They count toward `CLIPBOARD_MAX_PENDING` until deleted after `PRESENCE_TTL`                     |
| `AnswerJoin`, `RevealJoin`         | Fields on an existing entry                                          | The entry's own bounds; each is set once                                                         |
| `InviteDevice`                     | One `MemberRecord`, a device index entry, an open-invite index entry | Owner tab only, a device on the same network; `RATE_LIMIT_JOINS_PER_IP`; `CLIPBOARD_MAX_PENDING` |
| Anything in the database           | **Nothing.** Never                                                   |                                                                                                  |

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
- **When a call counts.** A lookup or a join request counts toward its per-IP limit once its fields check out and
  its stream is one of the caller's open streams, whatever happens next: a refused request counts too.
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

| Case                                                                             | Code                  | Reason                                          | The client                                                                                                                                                                  |
| -------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Too many lookups or requests                                                     | `resource_exhausted`  | none                                            | The person retries a code join; an invite's or own device's request ends as a failed one (below); the tab's own answer and reveal steps are sent again on the next snapshot |
| The code is unknown                                                              | `not_found`           | none                                            | "No clipboard with this code"                                                                                                                                               |
| The input can't be a code                                                        | `invalid_argument`    | none                                            | "No clipboard with this code" (the tab checks the input first, so this only follows a client bug)                                                                           |
| The code or clipboard has closed                                                 | `failed_precondition` | `ClipboardError` `REASON_CLOSED`                | "This clipboard has closed. Ask for a new code."                                                                                                                            |
| The clipboard is full                                                            | `resource_exhausted`  | `ClipboardError` `REASON_FULL`                  | "This clipboard is full"                                                                                                                                                    |
| The owner is inactive (or gone)                                                  | `failed_precondition` | `ClipboardError` `REASON_OWNER_INACTIVE`        | "Open clipboard.now on <owner device> so this device can join"                                                                                                              |
| Another tab of this device is in it                                              | `already_exists`      | `ClipboardError` `REASON_JOINED_ON_ANOTHER_TAB` | "Open in another tab"                                                                                                                                                       |
| Too many waiting joins on this clipboard                                         | `resource_exhausted`  | `ClipboardError` `REASON_TOO_MANY_REQUESTS`     | "Too many requests to join. Try again later."                                                                                                                               |
| An invite's or own device's request failed                                       | any                   | none                                            | "Couldn't ask to join. Try again." on its card (`failed`); it doesn't start again by itself; a code join's failure goes back to the person, who retries                     |
| An account clipboard's code, typed before this device has the owner device's key | —                     | —                                               | "The owner device isn't in My devices yet. Try again in a moment." (no request is sent; the key comes from My devices)                                                      |
| The invited device isn't on this network now                                     | `failed_precondition` | `ClipboardError` `REASON_NOT_ON_NETWORK`        | Removes it from "On this network"                                                                                                                                           |
| At the joining tab's clipboard limit                                             | `resource_exhausted`  | `ClipboardError` `REASON_CLIPBOARD_LIMIT`       | "You're already in a clipboard" (anonymous) or the limit message                                                                                                            |
| A step out of order (answer, reveal, accept)                                     | `failed_precondition` | none                                            | Refreshes the clipboard                                                                                                                                                     |
| The revealed key doesn't match the commitment                                    | `invalid_argument`    | none                                            | Starts again only when the user asks                                                                                                                                        |
| Not the side that may do this                                                    | `permission_denied`   | none                                            | Hides the action                                                                                                                                                            |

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
