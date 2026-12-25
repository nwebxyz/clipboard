# Clipboards and the live stream

> **Status:** the contracts exist (`clipboard.clipboard.v1` and `clipboard.stream.v1` in
> [packages/proto](../packages/proto/CLAUDE.md)). The API builds what this document describes: the live stream
> carries presence ([devices.md](devices.md)) and clipboards, which tabs start, extend, renew, close and leave, and
> the close sweep closes on time. The web client and its in-tab mock implement it too. Joining is in
> [joining.md](joining.md) and items in [items.md](items.md). The product rules are in [transfer-protocol.md](transfer-protocol.md);
> this document is how the API and clients carry them out.

How a tab starts a clipboard, keeps it alive, shares one live stream for everything it shows, and how a clipboard
closes. Device identity and presence are in [devices.md](devices.md).

## Summary

- Each tab opens **one stream**, `Subscribe`, and gets everything live through it: "On this network", "My
  devices", and every clipboard the tab can see. A tab has one stream however many clipboards it's in.
- The stream **is** the tab's presence. While it's open, the device is online and the tab's clipboards have an
  **active** owner. Nothing else marks a device online or an owner active.
- A clipboard belongs to the **tab** that started it, through that tab's stream. Its keys never leave the tab.
- Each change to a clipboard sends that clipboard's **full state** on the stream. The client replaces what it
  had. Its activity log is built from what changes, by the client.
- Clipboards live in Redis only, with TTLs. Nothing about a clipboard is ever written to the database.
- Everything an anonymous tab can make the API store is capped per stream or per public IP, and expires.

## What each store holds

```mermaid
flowchart LR
  subgraph Tab["In the tab (memory only)"]
    CK["clipboard key pair<br/>one per clipboard"]
    SID["stream_id"]
  end
  subgraph Redis["Redis (ephemeral)"]
    P["PresenceRecord<br/>one per open stream, TTL"]
    C["ClipboardRecord<br/>TTL = its close time"]
    CODE["ClipboardCodeRecord<br/>in use, or cooling down"]
    X["close-time index<br/>(sorted set of clipboard IDs)"]
    U["clipboards per account<br/>(set of clipboard IDs)"]
    L["rate-limit counters"]
  end
  SID -. "names" .-> P
  C -. "owner_stream_id" .-> P
  CODE -. "clipboard_id" .-> C
  CK -. "public key only" .-> C
```

| Where                       | What                                                    | Who writes it | How long                                            |
| --------------------------- | ------------------------------------------------------- | ------------- | --------------------------------------------------- |
| Tab memory                  | Clipboard key pairs, the tab's `stream_id`              | The client    | Until the tab closes or reloads                     |
| Redis `PresenceRecord`      | One per open stream (from [devices.md](devices.md))     | The API       | `PRESENCE_TTL` after the last heartbeat             |
| Redis `ClipboardRecord`     | Code, owner device and stream, owner public key, timers | The API       | Until it closes, then `PRESENCE_TTL`                |
| Redis `ClipboardCodeRecord` | Code → clipboard, or a tombstone                        | The API       | While in use, then `CLIPBOARD_CODE_COOLDOWN`        |
| Redis close-time index      | Clipboard IDs by the time they're due to close          | The API       | Until their clipboard closed and its items are gone |
| Redis account index         | IDs of the open clipboards a signed-in user is in       | The API       | Until the clipboard closes or the user leaves       |

The API never stores a private key, a content key, or anything about a clipboard in the database.

- **The account index** holds a clipboard while the user owns it on the account, or one of its devices holds a
  waiting (code or own-device) or joined entry in it, signed in. It's a sorted set of clipboard IDs per user, by the
  clipboard's maximum close time, so the key expires with its last clipboard. An entry goes when its clipboard
  closes or the user's last such entry in it ends, so leaving frees a place under the clipboard limit.
- Joining adds two indexes of its own (the clipboards each device has an entry in, and the open invites): see
  [joining.md](joining.md#what-each-store-holds).

## One stream per tab

```mermaid
sequenceDiagram
  participant T as Tab
  participant A as API instance holding the stream
  participant R as Redis
  T->>A: Subscribe(info, clipboard_ids: []) + x-device-secret (+ Authorization)
  A->>R: Is this public IP under STREAM_MAX_PER_IP?
  alt Over the cap
    A-->>T: resource_exhausted (StreamError REASON_STREAM_LIMIT)
  else Under the cap
    A->>R: Write PresenceRecord (stream_id, TTL PRESENCE_TTL)
    A-->>T: Event: connected(stream_id)
    A-->>T: Event: limits (this caller's tier limits, PRESENCE_TTL)
    A-->>T: Event: presence snapshot (nearby + my devices)
    A-->>T: Event: clipboard, once for each clipboard this tab can see
    loop While the stream is open
      A->>R: Refresh the PresenceRecord TTL every PRESENCE_TTL / 3
      R-->>A: Pub/sub: presence changed, clipboard changed
      A-->>T: Event: presence snapshot, or one clipboard's new state
      A-->>T: Event: heartbeat, when nothing else was sent for PRESENCE_TTL / 3
    end
  end
```

- **What's on it.** `Event` is one of: `connected` (the tab's `stream_id`, always first), `limits` (the caller's tier
  limits and the API's `PRESENCE_TTL`, right after `connected`), `presence` (the same `PresenceEvent` snapshot as before), `clipboard` (one
  clipboard's full state), `heartbeat` or `ping` (the tab answers it, see [pings](devices.md#pings)). Joining shows up in
  the `clipboard` snapshots (members, `viewer`), with no event of its own; items add item events. Each one names its clipboard, so the tab routes it by ID.
- **Which clipboards a tab sees:** the ones it owns, and, when signed in, every open clipboard **on its account**:
  `on_account`, started by this user while logged in, on any of its devices (so it can show, join or close them).
  A clipboard started before login stays on its own tab, even though its device is now on the account. Joining
  adds the ones it's a member of.
- **Snapshots, not changes.** A clipboard event carries the whole `Clipboard`. On `connected`, the tab drops every
  clipboard it doesn't hold keys for, and the events that follow send again every one that's still open: a
  reconnect needs nothing else, and an account clipboard that closed while the tab was away doesn't linger. The
  API sends at most one event per clipboard per second per stream, merging changes that arrive faster.
- **Heartbeats.** Proxies and load balancers cut responses that stay idle for about a minute, and a dead
  connection can look open to one side. So the API sends a `heartbeat` whenever nothing else was sent for
  `PRESENCE_TTL / 3`, and a tab that receives nothing at all for `PRESENCE_TTL` reconnects. The tab takes
  `PRESENCE_TTL` from the `limits` event (`presence_ttl`), so an operator can change it without tabs reconnecting
  in a loop; until the first `limits` arrives, it uses the default from `@clipboard/config`. It waits as long for
  the stream to bring what a lost `CreateClipboard` or `CreateItem` response made.
- **The activity log** is the client's: it writes lines from what changes between two states of a clipboard and
  from its own actions. The API sends nothing just for the log.
- **Why one stream.** Browsers allow only 6 connections to a host over HTTP/1.1, and a self-hosted server behind
  a plain proxy may be on HTTP/1.1. One stream also means one connection, one heartbeat, one `PresenceRecord` and
  one rate-limit hit per tab, and "device online" and "owner active" are the same fact.
- **Two tabs are two streams.** A clipboard lives in one tab, so two tabs are two owners. Sharing one stream
  between tabs would need a leader tab, and every clipboard of the other tabs would look inactive whenever the
  leader closed.

### Reconnecting

A stream lasts as long as the platform allows (some hosts end streams after an hour), and networks drop. The tab
reconnects at once if the stream stayed open at least one heartbeat interval (`PRESENCE_TTL / 3`; one that ended
sooner counts as a failed attempt, and the next waits the `RECONNECT_BACKOFF` steps), naming its previous stream and
the clipboards it still holds keys for:

```mermaid
sequenceDiagram
  participant T as Tab (owner)
  participant A as API
  participant R as Redis
  Note over T,A: The stream drops
  Note over R: After PRESENCE_TTL the old PresenceRecord expires:<br/>the owner looks inactive
  T->>A: Subscribe(info, previous_stream_id, clipboard_ids: [c1, c2])
  A->>R: Write the new PresenceRecord
  loop For each listed clipboard
    Note over A: Is its owner stream previous_stream_id?
    A->>R: Point owner_stream_id at the new stream
    A->>R: Publish "clipboard changed" (owner active)
  end
  A-->>T: connected(new stream_id), presence, clipboards
```

- The API moves a clipboard to the new stream only if its owner stream is the tab's `previous_stream_id`. Only the
  tab knows its stream ID (the API never sends it to anyone else), so naming it proves it's the same tab, and the
  takeover is immediate even while the old record hasn't expired yet (a dropped network, or reopening the stream
  after login). The API then deletes the old record, if it's one of the caller's device's streams. No other tab,
  not even one of the same browser, can take a clipboard over: it doesn't know the stream ID.
- `clipboard_ids` holds at most the caller's clipboard limit (`LIMIT_<TIER>_MAX_CLIPBOARDS`); a longer list is
  `invalid_argument`, so one call can't make the API look up and answer for any number of IDs.
- A listed clipboard that has closed comes back in its closed state, with the reason, and the tab drops it. If
  its record is already gone (the tab slept for hours), it comes back with only its ID, closed, reason unknown:
  the tab still deletes its keys and log.
- If a request to start a clipboard is still on its way, the reconnect first waits for it, up to `CREATE_WAIT`
  (10 seconds), so it can name that clipboard too.
- A tab back within `PRESENCE_TTL`, after a drop the API didn't notice, never looked inactive to anyone. When the API
  does see a stream end (a host that ends streams after an hour, a proxy cutting the connection), it deletes the
  stream's `PresenceRecord` at once, as in [devices.md](devices.md), so the owner is inactive until the tab is back,
  usually within a second. A stream that ends sends no clipboard event: other tabs notice at their next check (see
  [the owner](#the-owner-active-inactive-gone)), and a join tried in that moment gets `REASON_OWNER_INACTIVE`.

## Starting a clipboard

```mermaid
sequenceDiagram
  participant T as Tab
  participant A as API
  participant R as Redis
  Note over T: Adds an item or invites a device:<br/>creates a clipboard key pair in memory
  T->>A: CreateClipboard(stream_id, owner public key, X25519)
  Note over A: stream_id is an open stream of the caller's device?
  Note over A: Under the clipboard limit? (per stream anonymous, per account signed in)
  A->>R: Count against the code limit (per user signed in, per IP anonymous)
  A->>R: Pick a random code that's neither in use nor cooling down
  A->>R: Write ClipboardRecord, ClipboardCodeRecord, close-time index (+ account index)
  A-->>T: Clipboard (code 7Q4-KX9, timers, limit)
  A-->>T: Event: clipboard (on the stream too)
```

- **The clipboard limit.** Signed in, `LIMIT_<TIER>_MAX_CLIPBOARDS` counts the distinct open clipboards the user
  is in, owned, joined or waiting to join, from the account index. Anonymous, the API counts the clipboards this
  stream owns or holds a member entry in (`PresenceRecord.clipboard_ids`) against `LIMIT_ANONYMOUS_MAX_CLIPBOARDS`, so ignoring the rule in the client doesn't get a tab more. At the limit:
  `resource_exhausted` with `ClipboardError` `REASON_CLIPBOARD_LIMIT`.
- **A clipboard started before login** isn't on the account: it has no owner user, stays on that tab only and
  doesn't count toward the account. Logging in later doesn't move it.
- The owner's **tier** is copied onto the clipboard when it's created. It sets how many devices can join
  (`LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`), shown as "2 of 10 devices".
- **The code** is 6 random characters from the 32-character alphabet, retried until it's neither in use nor
  cooling down (see [the clipboard code](transfer-protocol.md#the-clipboard-code)).
- **The code limit counts after the clipboard limit**, as the diagram shows: a call refused at the clipboard limit
  uses no code. _New code_ counts after the owner-tab check.
- **A lost response.** If `CreateClipboard` succeeded but its response never arrived, the clipboard still comes on
  the stream. The tab recognises it by its `owner_public_key` instead of creating another (which the anonymous
  limit of one would refuse anyway).

## The owner: active, inactive, gone

```mermaid
stateDiagram-v2
  [*] --> Active: CreateClipboard
  Active --> Inactive: Stream drops (no LeaveClipboards)<br/>PresenceRecord expires
  Inactive --> Active: Tab reconnects with the clipboard ID
  Active --> Gone: LeaveClipboards, with members
  Inactive --> Gone: LeaveClipboards, with members
  Active --> [*]: LeaveClipboards, no members → closes
  Inactive --> [*]: Closes (idle, lifetime, Close clipboard)
  Gone --> [*]: Closes (idle, lifetime, Close clipboard)
```

- **Active:** the owner's stream is open. **Inactive:** its `PresenceRecord` is gone (the tab is asleep, offline,
  or its stream dropped). The idle timer keeps running either way.
- **Gone** is final. When a tab closes or reloads, it calls `LeaveClipboards(stream_id, clipboard_ids)` best
  effort (a `fetch` with `keepalive`, which survives the page closing and can send the device header). It works
  whether the stream is still open or not, so an inactive tab can leave too. For each listed clipboard whose owner
  stream is that `stream_id`: with no members it closes at once; with members its owner becomes gone and members
  can only download until it closes. If that call is lost, the owner just looks inactive until the clipboard
  closes on time. The call has `tab_closing` set, and a tab in no clipboard sends it too: the API also deletes the
  tab's `PresenceRecord` ([going offline](devices.md#going-offline)).
- With members, the owner leaving makes it gone instead of closing it; see [joining.md](joining.md).
- How others notice an inactive owner without any message: each stream holding a clipboard checks the owner's
  `PresenceRecord` at least once per `PRESENCE_TTL`, the same way presence lists drop expired devices. It rebuilds
  every clipboard it sees each `PRESENCE_TTL / 3`, when it refreshes its own record, and sends the ones that changed.

## Extending, a new code, closing

```mermaid
sequenceDiagram
  participant T as Owner tab (or a device on the account)
  participant A as API
  participant R as Redis
  alt Extend (owner tab)
    T->>A: ExtendClipboard(id, stream_id)
    A->>R: idle close = min(now + CLIPBOARD_IDLE_TTL, created_at + CLIPBOARD_MAX_LIFETIME)
  else New code (owner tab)
    T->>A: CreateClipboardCode(id, stream_id)
    A->>R: Count against the code limit
    A->>R: New ClipboardCodeRecord, and the old one becomes a tombstone
  else Close clipboard (owner tab, or any device logged in as its owner user)
    T->>A: CloseClipboard(id, stream_id)
    A->>R: Close it (see below)
  end
  A-->>T: Clipboard
  A->>R: Publish "clipboard changed"
```

- `ExtendClipboard` never goes past the maximum lifetime. Extending a clipboard that's about to hit it changes
  nothing, and the UI shows "Clipboards last up to 24 hours".
- After _New code_, the old code stops working at once and the link changes with it.
- **The owner is a tab, not a device.** Every owner call names the calling tab's `stream_id`, and the API checks
  it's the clipboard's owner stream (and a stream of the caller's device). Another tab of the same browser is not
  the owner: it can't extend, change the code or close as owner.
- `CloseClipboard` from another tab or device needs a login as the clipboard's owner user, and only works for a
  clipboard on the account. It needs no key: the API only marks it closed.
- A call on a clipboard that has already closed gets `failed_precondition` with `ClipboardError` `REASON_CLOSED`.
  A clipboard the caller may not act on gets `permission_denied`, and an unknown ID `not_found`.

### When a clipboard closes

Whatever the reason, closing is the same steps, done once (the first caller wins, in a Redis transaction):

```mermaid
sequenceDiagram
  participant W as Whoever closes it<br/>(a call, or the close sweep)
  participant R as Redis
  participant S as Streams that see it
  W->>R: Mark closed with its reason, remove from the account and device indexes
  W->>R: Code → tombstone for CLIPBOARD_CODE_COOLDOWN
  W->>R: Publish "clipboard changed"
  R-->>S: Clipboard event: closed, with the reason
  Note over S: Tabs delete its keys and log,<br/>then drop it
  Note over W: Items: blobs are deleted (items.md),<br/>then it leaves the close-time index
  W->>R: Delete the ClipboardRecord PRESENCE_TTL later
```

- **On time.** The `ClipboardRecord` keeps its idle and maximum close times. A **close sweep** on each API
  instance takes the clipboards that are due from the close-time index every `CLIPBOARD_SWEEP_INTERVAL` (5 s by
  default) and closes them, so a clipboard closes on time even when no stream is watching it. Each record also has a
  Redis TTL of its close time + `PRESENCE_TTL`, as a safety net.
- **Closing always cleans up.** A closed clipboard stays in the close-time index, due again `PRESENCE_TTL` after it
  closed, and leaves it once its items and blobs are dealt with. So the sweep finishes a close whose instance died halfway,
  and cleans up after a clipboard whose record expired before any sweep ran
  ([items.md](items.md#deleting-blobs-on-time)).
- **A closed record stays `PRESENCE_TTL`**, with its member hash, so a tab that reconnects within that time gets it
  closed, with the reason. After that a reconnect gets only its ID, closed, reason unknown.
- **Activity** (a device joining, an item added, a progress report of an upload) moves the idle close time to now +
  `CLIPBOARD_IDLE_TTL`, never past the maximum lifetime. **Downloads don't count**, and there's no grace period
  after the owner is gone: members download until the clipboard closes by the usual rules.
- Close reasons: `IDLE`, `MAX_LIFETIME`, `BY_OWNER` (_Close clipboard_ in the owner tab), `OWNER_LEFT` (the tab
  closed with no members, or the owner was gone and the last member left), `FROM_ACCOUNT` (_Close clipboard_ from another tab or device logged in to the account).

## Keeping anonymous tabs from flooding the API

Following the rule in [CLAUDE.md](../CLAUDE.md): an anonymous tab costs the API one stream, and everything it
creates is capped by that stream or its public IP, and expires.

| Action                                    | What it stores                                     | Bounded by                                                              |
| ----------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------- |
| Opening the stream                        | One `PresenceRecord`                               | `STREAM_MAX_PER_IP`; gone `PRESENCE_TTL` after close                    |
| Starting a clipboard                      | `ClipboardRecord`, `ClipboardCodeRecord`, an index | `LIMIT_ANONYMOUS_MAX_CLIPBOARDS` per stream; closes on time             |
| Starting or closing in a loop, _New code_ | One tombstone per code (~60 bytes)                 | `RATE_LIMIT_CODES_PER_IP`; each expires after `CLIPBOARD_CODE_COOLDOWN` |
| Reconnecting with clipboard IDs           | Nothing (lookups only)                             | At most `LIMIT_ANONYMOUS_MAX_CLIPBOARDS` IDs per call                   |
| Anything in the database                  | **Nothing.** Never                                 | Clipboards live in Redis only                                           |

- **No new per-tab connection.** Presence and clipboards share the stream, so the per-IP stream cap covers both.
- **Open clipboards are bounded without a new limit:** at most `STREAM_MAX_PER_IP` × `LIMIT_ANONYMOUS_MAX_CLIPBOARDS`
  per public IP, because each needs an open stream to be created.
- **Codes are the one thing that outlives a clipboard**, so they get their own limit. Without it, creating and
  closing clipboards in a loop at the general rate limit could leave millions of 7-day tombstones per IP.
  Anonymous callers are counted per public IP (`RATE_LIMIT_CODES_PER_IP`, `100/1h`: at most about 17,000
  tombstones a week per IP, around 1 MB). Signed-in users are counted per account instead
  (`RATE_LIMIT_CODES_PER_USER`, `30/1h`), so people sharing a carrier or office IP don't use up each other's
  codes, and flooding with codes needs accounts, which the login provider limits.
- **One cap now covers everything live.** Over `STREAM_MAX_PER_IP`, a new tab gets no stream at all, so no
  clipboards either, not just no "On this network". Many people behind one carrier IP (mobile networks share
  them) could hit it, so the default goes up to `1000`, and the nearby list is cut to `PRESENCE_MAX_NEARBY` so
  snapshots stay small.

### Configuration (lands with the API code, not with the contracts)

| Variable                    | Open-source default | Suggested hosted value | What it does                                                                    |
| --------------------------- | ------------------- | ---------------------- | ------------------------------------------------------------------------------- |
| `STREAM_MAX_PER_IP`         | `1000`              | `1000`                 | Open streams per public IP (IPv6: per `/64`)                                    |
| `PRESENCE_MAX_NEARBY`       | `50`                | `50`                   | Most devices listed under "On this network" in one snapshot                     |
| `RATE_LIMIT_CODES_PER_IP`   | `100/1h`            | `100/1h`               | Codes issued to anonymous callers per public IP (new clipboards and _New code_) |
| `RATE_LIMIT_CODES_PER_USER` | `30/1h`             | `30/1h`                | Codes issued per signed-in user (new clipboards and _New code_)                 |

The existing `LIMIT_<TIER>_MAX_CLIPBOARDS`, `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`, `CLIPBOARD_IDLE_TTL`,
`CLIPBOARD_MAX_LIFETIME` and `CLIPBOARD_CODE_COOLDOWN` are used as they are.

## Errors the client acts on

| Case                                      | Code                  | Reason                                    | The client                                                                                                   |
| ----------------------------------------- | --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Too many calls, or too many codes         | `resource_exhausted`  | none                                      | Says it's busy, and the person retries; the tab's own steps are sent again on the next snapshot or reconnect |
| Too many streams on this IP               | `resource_exhausted`  | `StreamError` `REASON_STREAM_LIMIT`       | Says the network is busy, retries later                                                                      |
| At the clipboard limit                    | `resource_exhausted`  | `ClipboardError` `REASON_CLIPBOARD_LIMIT` | "You're already in a clipboard" (anonymous) or the limit message                                             |
| The clipboard has closed                  | `failed_precondition` | `ClipboardError` `REASON_CLOSED`          | Drops it                                                                                                     |
| Not the owner tab (or not its owner user) | `permission_denied`   | none                                      | Hides the action                                                                                             |
| Unknown clipboard or stream               | `not_found`           | none                                      | Reopens its stream, and drops it once the stream confirms it's gone                                          |

## Contracts

```
packages/proto/clipboard/
  clipboard/v1/
    clipboard.proto       Clipboard (Owner, State, CloseReason, KeyAlgorithm), MemberState,
                          ClipboardRecord, ClipboardCodeRecord (Redis)
    errors.proto          ClipboardError
    public_service.proto  PublicClipboardService
  stream/v1/
    stream.proto          Event (connected | limits | presence | clipboard | heartbeat | item)
    errors.proto          StreamError (REASON_STREAM_LIMIT)
    public_service.proto  PublicStreamService
  device/v1/
    public_service.proto  SubscribePresence removed (now Subscribe); UpdatePresence stays
    errors.proto          REASON_PRESENCE_LIMIT removed (now StreamError REASON_STREAM_LIMIT); the rest renumbered
    presence.proto        PresenceRecord gains clipboard_ids (the clipboards its stream owns or holds an entry in)
```

| Service                  | RPC                   | Request → response                                   | Notes                                    |
| ------------------------ | --------------------- | ---------------------------------------------------- | ---------------------------------------- |
| `PublicStreamService`    | `Subscribe`           | `SubscribeRequest` → stream `Event`                  | One per tab. Online + owner active       |
| `PublicClipboardService` | `CreateClipboard`     | `CreateClipboardRequest` → `Clipboard`               | Tied to the tab's stream                 |
| `PublicClipboardService` | `ExtendClipboard`     | `ExtendClipboardRequest` → `Clipboard`               | Owner device                             |
| `PublicClipboardService` | `CreateClipboardCode` | `CreateClipboardCodeRequest` → `Clipboard`           | _New code_. Owner device                 |
| `PublicClipboardService` | `CloseClipboard`      | `CloseClipboardRequest` → `Clipboard`                | Owner device, or a device on its account |
| `PublicClipboardService` | `LeaveClipboards`     | `LeaveClipboardsRequest` → `LeaveClipboardsResponse` | Tab closing. Best effort                 |

- `SubscribeRequest`: `DeviceInfo info`, `optional string previous_stream_id` and `repeated string clipboard_ids`
  (both only after a reconnect).
- `Clipboard` (what the API returns): `id`, `code`, `Owner owner` (`device_id`, `DeviceInfo info`),
  `owner_public_key`, `owner_key_algorithm` (`KEY_ALGORITHM_X25519`), `MemberState owner_state` (active,
  inactive, gone; PR 3's members use the same enum), `State state` (open, closed), `CloseReason close_reason`, `bool on_account` (false shows
  "This device only"), `optional uint32 max_devices` (absent = unlimited), `idle_expires_at`, `max_expires_at`,
  `created_at`.
- `ClipboardRecord` (Redis, never returned): the same, minus `owner_state`, plus `owner_stream_id`,
  `owner_left_at` (set: gone; active or inactive is worked out from the owner's `PresenceRecord` when an event is
  sent, as `Device.online` is), `optional string owner_user_id`, `account.v1.Tier owner_tier`, `closed_at` and
  `updated_at`. Kept apart from `Clipboard` so the owner's stream and user can't end up in a response, as with
  `Device` and `DeviceRecord`.
- `ClipboardCodeRecord` (Redis): `code`, `optional string clipboard_id` (absent: cooling down), `created_at`,
  `expires_at`.
- `stream_id` in every clipboard call names one of the caller's own tabs, not the caller: the API checks it's an
  open stream of the caller's device, opened under the same login as the call (logged out, or as the same user),
  and owner calls check it's the clipboard's owner stream. Anything else is `not_found`, and the tab reopens its
  stream. `LeaveClipboards` also lists the tab's clipboards, because its stream may already be gone: it checks only
  that the stream was one of the caller's device's.
- `Event.heartbeat` keeps the stream alive through proxies; `Event.connected` resets the tab's list;
  `Event.limits` tells the tab its limits, so it checks before starting and words its messages with real numbers,
  and the presence TTL its silence check uses.
- **`PRESENCE_MAX_PER_IP` becomes `STREAM_MAX_PER_IP`** (default `1000`, was `100`): it caps every tab's stream,
  not just presence. Its error moves with it, from `DeviceError` `REASON_PRESENCE_LIMIT` to `StreamError`
  `REASON_STREAM_LIMIT`.
- **A breaking change, once.** `SubscribePresence` and `REASON_PRESENCE_LIMIT` are removed, so `buf breaking`
  flags this PR. Nothing uses them yet, so they're deleted, not reserved, and the other `DeviceError` reasons
  are renumbered from 1. Until the first release, a breaking change is allowed when the PR says
  why and carries the `proto-breaking-allowed` label; after it, it needs a new `v2` package.

## Coming next

- **Items** are in [items.md](items.md): upload and download URLs, wrapped keys, item events on the stream, and
  deleting blobs when a clipboard closes.
