# Devices, accounts and presence

> **Status:** the contracts exist (`clipboard.account.v1`, `clipboard.device.v1` and `clipboard.stream.v1` in
> [packages/proto](../packages/proto/CLAUDE.md)). The API side is built: devices, the device check, presence and
> the live stream's presence events. So is the web client's, with its in-tab mock. Clipboards and the live
> stream are in [clipboards.md](clipboards.md), joining in [joining.md](joining.md) and items in [items.md](items.md).

How a device gets an identity, proves it on every call, shows up under "On this network" and "My devices", and
how the API keeps anonymous devices from flooding it.

## Summary

- Every device makes a random **device secret** on first run. Its **device ID** is a hash of that secret.
- Every call sends the secret in a header. The API recomputes the ID from it. Nothing is stored to check it, so
  an anonymous device costs the API **no storage at all** until it does something.
- Anonymous devices are never written to the database. They exist only as presence entries in Redis, with a short TTL.
- A logged-in device is registered in the database once, after login. Only authenticated calls ever touch the
  database.
- "On this network" is the devices with an open stream from the same public IP (the same `/64` for
  IPv6). "My devices" is the account's registered devices, with online or last seen.

## What each store holds

```mermaid
flowchart LR
  subgraph Device["On the device: device storage (IndexedDB on the web)"]
    S["device secret"]
    K["long-term signing key pair<br/>(non-extractable)"]
    T["trusted devices list"]
    N["fruit name"]
  end
  subgraph Redis["Redis (ephemeral)"]
    P["PresenceRecord<br/>one per open stream, TTL"]
    I["presence indexes per public IP<br/>(stream IDs, capped)"]
    J["presence index per device<br/>(stream IDs)"]
    L["rate-limit counters"]
  end
  subgraph Mongo["Database: PostgreSQL or MongoDB (durable, logged-in only)"]
    U["User<br/>id, tier"]
    D["DeviceRecord<br/>id, user_id, info, signing key, last seen"]
  end
  subgraph Cache["Cache Redis (optional)"]
    CU["copy of User"]
    CD["copy of DeviceRecord"]
  end
  U -. "TTL" .-> CU
  D -. "TTL, dropped on a change" .-> CD
  S -. "hash = device ID" .-> P
  S -. "hash = device ID" .-> D
  K -. "public key only" .-> D
```

| Where                                 | What                                                                                                        | Who writes it                        | How long                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------- |
| Device storage (IndexedDB on the web) | Device secret, signing key pair, trusted list, name                                                         | The client                           | Until logout or the user clears it       |
| Redis `PresenceRecord`                | Device ID, info (name, type, OS, client), IP, user ID                                                       | The API, while a stream is open      | `PRESENCE_TTL` after the last heartbeat  |
| Redis presence indexes per public IP  | Stream IDs open from one public IP, by expiry (counted against `STREAM_MAX_PER_IP`) and by when they opened | The API                              | Entries expire with their record         |
| Redis presence index per device       | Stream IDs open for one device, by expiry. Finds a device's streams (online, renames); not a cap            | The API                              | Entries expire with their record         |
| Database `User`                       | ID (from the login token), tier                                                                             | The API, on the first logged-in call | Durable                                  |
| Database `DeviceRecord`               | Device ID, user ID, info, signing public key, last seen                                                     | `AuthDeviceService.CreateDevice`     | Until `DeleteDevice` (logout or removed) |
| Cache Redis `User` (optional)         | A copy of the `User` record                                                                                 | The API, when it reads the record    | `CACHE_USERS_TTL`                        |
| Cache Redis `DeviceRecord` (optional) | A copy of a registered device's `DeviceRecord`                                                              | The API, when it reads the record    | `CACHE_DEVICES_TTL`, or the next change  |

The API stores no email, name or picture for a user. The web app reads those from the login provider.

## Device identity

### The device secret and ID

```
device secret = 32 random bytes, made once on the device
device ID     = first 16 bytes of SHA-256("clipboard.now device v1" ‖ device secret), base32
```

- The client sends the secret on every call, in the `x-device-secret` header (base64url). It never sends the ID:
  the API works it out.
- Because the ID is a hash of the secret, **knowing a device ID gives nothing**. Other people do see IDs ("On
  this network" lists them so they can be invited, and an owner sees its members), but none of them can act as
  that device. The ID of a **target** device (renaming or removing one of the account's devices, inviting one)
  is a normal request field.
- There's nothing to register and nothing to look up. A new device is simply a new secret, and checking a call
  is one hash. The API keeps no credential table, so random secrets can't fill one.
- The secret is a credential, not an encryption key: it opens nothing and encrypts nothing. Like keys, it's
  never logged, put in an error or sent to analytics.
- A request never carries the **caller's own** device ID or user ID. Handlers get both from the verification base
  classes:
  `this.caller(ctx).device` and `this.caller(ctx).user`.

### Every call

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Redis
  participant M as Database
  Note over C: First run: makes the device secret,<br/>a signing key pair and a fruit name<br/>(checked once it's online)
  C->>A: Any call + x-device-secret (+ Authorization when logged in)
  Note over A: Public IP blocked? → permission_denied (no I/O)
  Note over A: Checks the header's shape (no I/O)
  Note over A: device ID = hash(secret)
  opt Public RPC
    A->>R: Rate limit for this public IP
  end
  alt Logged in
    Note over A: Verifies the login token
    opt Authenticated RPC
      A->>R: Rate limit for this user
    end
    A->>M: User (tier), DeviceRecord for this ID
    Note over A,M: With a cache Redis, both come from their copies there<br/>(CACHE_USERS_TTL, CACHE_DEVICES_TTL); a change to a device drops its copy
    Note over A: Registered to another user → permission_denied
  else Anonymous
    Note over A: Nothing else. Never reads the database
  end
  A-->>C: Result
```

- A missing or malformed header → `unauthenticated` with `REASON_DEVICE_SECRET_INVALID`, before any Redis or
  database call. A bare `unauthenticated`, without that reason, is about the login token. The client renews its
  token itself before it expires (Firebase's ID token, renewed before each call once it's within five minutes of
  expiring), so a token the API refuses all the same isn't sent again on purpose: the call fails, the page says
  "Your login was refused. Log out, then log in again." and the client keeps its identity.
- A signed-in call, public or authenticated, whose device ID is registered to **another** user →
  `permission_denied`. The client then
  makes a new device secret, a new signing key pair and a new ID (it keeps its fruit name), and registers it.
  This happens when someone logs in to a different account on a browser that was never logged out.

### Errors the client acts on

Errors that need a different reaction carry a `DeviceError` detail with a reason. A bare `resource_exhausted`,
with no detail, always means "rate limited": the person retries what they asked for, and the tab sends its own
background steps again later.

| Case                                    | Code                  | Reason                              | The client                                             |
| --------------------------------------- | --------------------- | ----------------------------------- | ------------------------------------------------------ |
| Too many calls from this IP             | `resource_exhausted`  | none                                | The person retries; the tab's own steps go again later |
| Too many streams on this IP             | `resource_exhausted`  | `StreamError` `REASON_STREAM_LIMIT` | Says the network is busy                               |
| The account has too many devices        | `resource_exhausted`  | `REASON_DEVICE_LIMIT`               | Stays unregistered, says why                           |
| Device ID registered to another account | `permission_denied`   | `REASON_REGISTERED_TO_ANOTHER_USER` | Makes a new identity                                   |
| Same device ID, different signing key   | `failed_precondition` | `REASON_SIGNING_KEY_CHANGED`        | Makes a new identity                                   |
| Missing or malformed device secret      | `unauthenticated`     | `REASON_DEVICE_SECRET_INVALID`      | Makes a new identity                                   |
| Login token missing, invalid or expired | `unauthenticated`     | none                                | Says the login was refused; keeps its identity         |

## Presence: "On this network" and "My devices"

A device is **online** while it holds an open `Subscribe` stream: the one live stream each tab opens, which also
carries its clipboards (see [clipboards.md](clipboards.md#one-stream-per-tab)). There's no separate "go online"
call.

```mermaid
sequenceDiagram
  participant C as Client (Mango)
  participant A as API instance holding the stream
  participant R as Redis
  participant O as Other devices on the same IP
  C->>A: Subscribe(info: Mango, desktop, macOS, Chrome)
  A->>R: Is this public IP under STREAM_MAX_PER_IP?
  alt Over the cap
    A-->>C: resource_exhausted (StreamError REASON_STREAM_LIMIT)
  else Under the cap
    A->>R: Write PresenceRecord (TTL PRESENCE_TTL), add to the IP and device indexes
    A->>R: Publish "presence changed" for this IP (and this account)
    A-->>C: connected(stream_id), then a PresenceEvent snapshot (nearby + my devices)
    R-->>O: "presence changed"
    O-->>O: Each stream sends its own fresh snapshot
    loop Every PRESENCE_TTL / 3 while the stream is open
      A->>R: Refresh the TTL
    end
  end
  Note over C: Tab closes
  C->>A: LeaveClipboards(stream_id, tab_closing)
  A->>R: Delete the record, publish "presence changed"
  Note over R: If the instance died instead, the record<br/>expires after PRESENCE_TTL
```

- **A device is a browser, not a tab.** Every tab of a browser shares one device secret, so one device ID. Each
  tab opens its own stream and the API keeps one `PresenceRecord` per stream: the device is online while any of
  its tabs is, and lists show it once. (Clipboards are still per tab: see
  [transfer-protocol.md](transfer-protocol.md#clipboards-live-in-one-browser-tab).)
- **One snapshot per change.** Every `PresenceEvent` carries both full lists: `nearby` (devices on this IP) and,
  when logged in, `my_devices` (every registered device of the account, with online and last seen). A
  reconnecting client needs nothing special: the first event is the whole picture. The API sends at most one
  snapshot per second per stream, merging changes that arrive faster.
- **Nearby** lists every online device on the same IP except this device and the account's registered devices
  (those are under "My devices"). A device logged in to the account but not registered (`CreateDevice` refused it at
  the device limit) is listed here, like any other device on the network. Each one shows the same fields for
  everyone: name, type, OS, client and "Online". No account name, email or picture, ever. When more than
  `PRESENCE_MAX_NEARBY` devices are online on the IP, the list holds the ones that came online most recently, in a
  stable order.
- **Same network** means the same public IPv4 address, or the same IPv6 `/64` (devices on one home or office
  network get different IPv6 addresses inside one `/64`). A device on IPv4 and another on IPv6 don't see each
  other; that's a known limit of server-side discovery.
- **Last seen:** for a registered device, the API writes `last_seen_at` to its `DeviceRecord` when its stream
  opens and when it closes. That's what "Last seen 2 h ago" shows.
- **Expired records.** Every stream re-reads its IP's index at least once per `PRESENCE_TTL`, so a device whose
  API instance died disappears from the lists within one TTL.
- **A tab that's gone** is found by [pings](#pings), when the API never sees its connection close.
- A stream lasts as long as the platform allows (some hosts end streams after an hour). The client
  reconnects at once if the stream stayed open at least one heartbeat interval (`PRESENCE_TTL / 3`; otherwise after
  the `RECONNECT_BACKOFF` steps, see [reconnecting](clipboards.md#reconnecting)), and others see no change if it's
  back within `PRESENCE_TTL`.

### Going offline

- **A tab that closes or reloads says so:** it calls `LeaveClipboards` with `tab_closing`, best effort (a `fetch` with
  `keepalive`), whether or not it's in a clipboard. The API deletes the tab's `PresenceRecord` and tells the devices
  that list it.
- **When the API sees the connection close,** it deletes the record too. It can't count on that: a host may keep the
  API's side open after the client went (Cloud Run does over HTTP/1.1), and the API goes on refreshing the record.

### Renaming

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant R as Redis
  participant M as Database
  alt Not registered: rename this device
    Note over C: Saves the new name locally
    C->>A: UpdatePresence(info)
    A->>R: Update PresenceRecord, publish "presence changed"
  else Registered: rename any of my devices
    C->>A: UpdateDevice(id, name)
    A->>M: Update DeviceRecord
    A->>R: Update its PresenceRecord if online, publish
    A-->>C: Device
  end
```

Device names are 1 to 64 characters, counted after trimming spaces, and the API stores the trimmed name. A name
outside that is `invalid_argument` on `Subscribe`, `UpdatePresence`, `CreateDevice` and `UpdateDevice`. For a registered device, the name in the database wins: the API uses it in
presence, whatever the stream request says. Type, OS and client are different: the API refreshes them in the database
from each `CreateDevice` and each stream open when they've changed (after a browser update, say). So
`UpdateDevice` only renames.

### Pings

The API can't count on seeing a tab's connection close. A host may keep the API's side open after the client went
(Cloud Run does over HTTP/1.1), and a crashed browser or a lost network may close nothing at all. The API would go on
refreshing the record, and list the device until the host ends the stream. So the API asks:

```mermaid
sequenceDiagram
  participant C as Tab
  participant A as API instance holding the stream
  participant B as Any API instance
  participant R as Redis
  loop Every STREAM_PING_INTERVAL
    A-->>C: Event: ping(number)
    C->>B: AnswerPing(stream_id, number)
    B->>R: Set answered_ping in the PresenceRecord
  end
  Note over C: The tab is gone, and the API doesn't know
  A-->>C: Event: ping(number)
  Note over A: The next ping is due, and this one has no answer
  A->>R: Delete the record, publish "presence changed"
```

- A tab that went without a word is offline one to two `STREAM_PING_INTERVAL`s later.
- An open tab's stream goes on: a ping changes nothing on the page. If an answer is lost, the API ends the stream and
  the tab reconnects at once.
- **Only tabs that answer are asked:** they say so in `SubscribeRequest.answers_pings`. An older client is never
  pinged, so its stream isn't ended for not answering.
- Each open tab makes one call per interval, which counts toward `RATE_LIMIT_PUBLIC_PER_IP`. It stores nothing new. A
  refused answer is a missing one, so with more tabs on one public IP than that limit allows, raise the limit or the
  interval.

### A new device's name

A browser can't read its device's name, so a new browser device draws a random fruit name (`randomFruitName` in
[`@clipboard/protocol`](../packages/protocol/CLAUDE.md)). It draws it before its stream opens, so it knows no other
names yet. So that two devices on one network, or on one account, rarely show the same name, the device checks a name
it has just drawn once it can see the others:

```mermaid
sequenceDiagram
  participant C as Client (new device)
  participant A as API
  Note over C: Draws a name ("Kiwi") and saves it
  C->>A: Subscribe(info: Kiwi, …)
  A-->>C: connected, then the first PresenceEvent
  Note over C: "Kiwi" is under "On this network" or "My devices"<br/>Draws again ("Plum") and saves it
  alt Not registered
    C->>A: UpdatePresence(info: Plum, …)
  else Registered
    C->>A: UpdateDevice(id, Plum)
  end
```

- **Only a name just drawn:** the first run's, and the new device's that logging out makes (also when the tab follows
  a logout in another tab, or one the login provider ended, and makes the new device itself). Never a name the person
  typed, one kept from an earlier visit, or the name a new identity keeps after the API refused the device.
- The device opens its stream as usual. On the **first presence event** of a stream that connected as that device, it
  compares the name, trimmed and ignoring case, with the names under "On this network" and "My devices". Its own entry
  in "My devices" doesn't count.
- If the name is taken, it **draws again, up to 3 times**, skipping a name that is taken. If all 3 are taken, it adds
  a random number from 0 to 999 to the last fruit drawn, after a space ("Banana 12"), choosing only among numbers
  that give a name nobody there has. `uniqueFruitName` in `@clipboard/protocol` does this.
- It **saves the new name** in device storage and sends it as a rename of this device is sent (see
  [renaming](#renaming)): `UpdatePresence`, since a new device isn't registered yet. A device that is registered by
  then gets `UpdateDevice` instead: logged in on its first run (the browser kept its login), which registers it before
  its stream opens, or still logged in after a logout whose sign-out failed. Other devices may see the first name for
  about a second.
- A name given meanwhile stays: if the person renamed the device, or another tab made a new device, nothing changes.
  Only the tab that drew the name checks it. Another tab of the browser that takes the device doesn't.
- If `UpdatePresence` fails, the device's next stream carries the new name. If `UpdateDevice` fails, the tab sends
  it again on its next reconnect, while "My devices" still lists the device.
- A name is checked once. A tab closed before its first stream connected leaves its name unchecked: on the next visit
  it's no longer a name just drawn.
- Every name it can give is within `DEVICE_NAME_MIN_LENGTH` to `DEVICE_NAME_MAX_LENGTH` (1 to 64 characters): the
  longest fruit with a number has 16, so the API never refuses one with `invalid_argument`.
- It adds nothing an anonymous caller can make the API store: at most one `UpdatePresence` per new device, under the
  per-IP rate limit.

## Logging in and out

Login happens in a pop-up, so the tab keeps its device secret, its clipboards and their keys. With several ways to
log in (`VITE_LOGIN_PROVIDERS`), _Log in_ first lists them ("Sign in with Google", …, each with its logo); with one,
its window opens at once. With the email login (`email`), the list always opens, with an email field under the
providers: _Sign in_ emails a sign-in link (no password). The link opens `/login/email` in a new tab, which logs in
there and starts nothing else; the tab that asked hears of the login as one in another tab (below), so it keeps its
clipboards and never reloads. A link opened in another browser asks for the email first.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant M as Database
  Note over C: Logs in (pop-up), gets a login token
  C->>A: CreateDevice(info, signing public key, ED25519)<br/>+ x-device-secret + Authorization
  A->>M: User for this login (create with DEFAULT_TIER if new)
  alt Same ID, same user, same signing key
    A-->>C: Device (already registered: nothing changes)
  else Same ID, different signing key
    A-->>C: failed_precondition → client makes a new identity
  else Same ID, another user
    A-->>C: permission_denied → client makes a new identity
  else New, and the account is at LIMIT_<TIER>_MAX_DEVICES
    A-->>C: resource_exhausted (REASON_DEVICE_LIMIT) → stays unregistered
  else New
    A->>M: Insert DeviceRecord
    A-->>C: Device
  end
  Note over C: Reopens Subscribe with the token and previous_stream_id:<br/>now it also gets "My devices"
```

- `CreateDevice` is called after every login and is idempotent.
- The signing key is a raw 32-byte Ed25519 public key (`KEY_ALGORITHM_ED25519`); anything else is `invalid_argument`.
- The device limit is a count followed by an insert, not one atomic step: `CreateDevice` calls sent at the same moment
  can take an account a little past `LIMIT_<TIER>_MAX_DEVICES`. That's accepted.
- A signing key never changes for a device ID. A new key means a new device, so other devices see it as a new
  device to trust (see [my devices](transfer-protocol.md#my-devices-trusting-a-new-device)), never as a silent
  key change.
- **Logging out** calls `DeleteDevice` for this device, then the client deletes its device secret, its signing
  key pair and its trusted list, and makes new ones, with a new name (see
  [a new device's name](#a-new-devices-name)). The next person on that browser is a new anonymous device.
  This keeps "My devices" from filling up with old browsers. If removing the device from the account
  (`DeleteDevice`) fails, the user is told.
- Logging out, and a login that turns out to need a new identity, leave every open clipboard first: a clipboard
  can't survive a device ID change.
- **Other tabs.** The browser keeps the login, so it's still there after a reload, and every tab of the browser
  shares it, as they share the device. A tab follows a login or logout that happens outside it. Logged in
  elsewhere, it registers (`CreateDevice`) and reopens its stream with the token. Logged out elsewhere, or when the
  login provider ends the login (the account disabled or deleted), it leaves every clipboard it's in as the device
  alone, takes the new device the logging-out tab made, or makes one, and opens a fresh stream. A login the provider
  ended has no token left for `DeleteDevice`, so the old device stays on the account, and the user is told, as when
  `DeleteDevice` fails. A tab that logs out after another tab already did (it hadn't heard yet) takes that tab's new device too,
  rather than making a second one, and says nothing about the old device, which the first tab removed.
- `DeleteDevice` also works for any other device of the account (a lost phone). The other devices drop it from
  their trusted lists the next time they see the account's device list without it.

## Keeping anonymous devices from flooding the API

Anyone can make as many device secrets as they like, for free. So **a device secret is not a resource**: the API
never stores anything just because it saw a new one. Everything that does cost something is capped by public IP
or by account, never by device.

### What an anonymous device can make the API store

| Action                     | What it stores                                                | Bounded by                                                             |
| -------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Any call with a new secret | Nothing                                                       | The per-IP request rate limit                                          |
| Opening a stream           | One `PresenceRecord` (~300 bytes) and its three index entries | `STREAM_MAX_PER_IP`; gone `PRESENCE_TTL` after close                   |
| Starting clipboards        | See [clipboards.md](clipboards.md)                            | `LIMIT_ANONYMOUS_MAX_CLIPBOARDS` per stream, `RATE_LIMIT_CODES_PER_IP` |
| Uploading items            | See [items.md](items.md)                                      | `LIMIT_ANONYMOUS_MAX_ITEM_SIZE`, clipboard lifetime                    |
| Anything in the database   | **Nothing.** Never                                            | Only authenticated calls write the database                            |

### The limits

1. **Cheap rejects first.** The header's shape is checked before any I/O. A request that fails it never reaches
   Redis.
2. **Request rate limits on every RPC:** public RPCs per public IP (a Redis counter per IPv4 address or IPv6
   `/64`), `RATE_LIMIT_PUBLIC_PER_IP`; authenticated RPCs per user, `RATE_LIMIT_AUTH_PER_USER`.
   `RATE_LIMIT_ENABLED=false` turns both off (for a deployment that limits at its edge instead). Hosted deployments
   can add an edge limit in front (outside this repo); the built-in one is what a self-hosted server gets.
3. **Stream cap per IP:** `STREAM_MAX_PER_IP` open streams from one public IP. Past it, a new tab gets
   `resource_exhausted` and no stream at all (so no clipboards either), and the app says the network is busy.
   Many people can share one carrier IP, so the default is high (`1000`).
4. **Bounded presence lists.** A snapshot never lists more than `PRESENCE_MAX_NEARBY` nearby devices, so a busy IP
   can't make snapshots huge. On a crowded IP the list holds the devices that came online most recently, so someone
   opening many tabs on the same IP can still crowd it; that only hides devices, it can't join or invite anything.
5. **The database is for logged-in devices only,** behind a verified login token, and capped per account by
   `LIMIT_<TIER>_MAX_DEVICES` (counted, then inserted: a burst of `CreateDevice` calls can go a little past it). Flooding the database means making accounts, which the login provider limits.
6. **Redis memory has a ceiling you can work out:** about `STREAM_MAX_PER_IP` × 450 bytes per active IP (each stream's record and
   its three index entries), plus
   small counters. Nothing anonymous lives longer than its TTL.

### New configuration (lands with the API code, not with the contracts)

| Variable                   | Open-source default | Suggested hosted value | What it does                                            |
| -------------------------- | ------------------- | ---------------------- | ------------------------------------------------------- |
| `PRESENCE_TTL`             | `1m`                | `1m`                   | How long a device stays online after its last heartbeat |
| `STREAM_MAX_PER_IP`        | `1000`              | `1000`                 | Open streams per public IP (IPv6: per `/64`)            |
| `PRESENCE_MAX_NEARBY`      | `50`                | `50`                   | Most devices listed under "On this network"             |
| `RATE_LIMIT_PUBLIC_PER_IP` | `600/1m`            | `600/1m`               | Public RPC calls per public IP                          |
| `RATE_LIMIT_AUTH_PER_USER` | `600/1m`            | `600/1m`               | Authenticated RPC calls per signed-in user              |
| `RATE_LIMIT_ENABLED`       | `true`              | `true`                 | `false` turns off the two limits above                  |
| `LIMIT_FREE_MAX_DEVICES`   | `10`                | `10`                   | Registered devices per account, free tier               |
| `LIMIT_PAID_MAX_DEVICES`   | `unlimited`         | `100`                  | Registered devices per account, paid tier               |

The abuse limits (the first six) have real defaults even when self-hosted, unlike the other tier limits: a
self-hosted server open to the internet needs them just as much. `LIMIT_FREE_MAX_DEVICES` has one too (10); set it
higher, or to `unlimited`, for more.

## Contracts

```
packages/proto/clipboard/
  account/v1/
    account.proto         Tier, User (database)
  device/v1/
    errors.proto          DeviceError (error detail with a reason)
    device.proto          DeviceInfo (Type, Os, Client), Device, DeviceRecord (database)
    presence.proto        PresenceRecord (Redis), NearbyDevice, PresenceEvent
    public_service.proto  PublicDeviceService
    auth_service.proto    AuthDeviceService
  stream/v1/              Subscribe: the live stream (see clipboards.md)
```

| Service               | RPC              | Request → response                                 | Notes                               |
| --------------------- | ---------------- | -------------------------------------------------- | ----------------------------------- |
| `PublicStreamService` | `Subscribe`      | `SubscribeRequest` → stream `Event`                | Open = online. Carries `DeviceInfo` |
| `PublicStreamService` | `AnswerPing`     | `AnswerPingRequest` → `AnswerPingResponse`         | The tab is still there              |
| `PublicDeviceService` | `UpdatePresence` | `UpdatePresenceRequest` → `UpdatePresenceResponse` | Rename an unregistered device       |
| `AuthDeviceService`   | `CreateDevice`   | `CreateDeviceRequest` → `Device`                   | After login. Idempotent             |
| `AuthDeviceService`   | `GetDevices`     | `DevicesRequest` → `DevicesResponse`               | The account's devices               |
| `AuthDeviceService`   | `UpdateDevice`   | `UpdateDeviceRequest` → `Device`                   | Rename any of the account's devices |
| `AuthDeviceService`   | `DeleteDevice`   | `DeleteDeviceRequest` → `DeleteDeviceResponse`     | Logout, or remove a lost device     |

- `Tier`: `TIER_UNKNOWN`, `TIER_ANONYMOUS` (never stored on a `User`; the clipboard PR reuses it for the owner's
  tier), `TIER_FREE`, `TIER_PAID`.
- `Device` (what the API returns) and `DeviceRecord` (what the database stores) are separate messages, so a stored
  field such as `user_id` can't end up in a response by mistake.
- `Device.KeyAlgorithm`: `KEY_ALGORITHM_UNKNOWN`, `KEY_ALGORITHM_ED25519`.
- There's no account service yet: nothing calls one.

## Related documents

- [clipboards.md](clipboards.md): the live stream that carries presence, and clipboards.
- [architecture.md](architecture.md): "Device identity" points here.
- [security.md](security.md): the device secret is a credential, never logged; the threat model covers "someone
  flooding the API with anonymous devices" and "someone who knows another device's ID".
- [services/api/CLAUDE.md](../services/api/CLAUDE.md): the `x-device-secret` header, `caller.device`, CORS
  allowing the header, anonymous calls never reading the database.
- [packages/proto/CLAUDE.md](../packages/proto/CLAUDE.md): requests never carry the caller's device or user ID;
  errors the client acts on carry a typed reason.
- [configuration.md](configuration.md) and `.env.sample` gain the variables above when the API code lands.
