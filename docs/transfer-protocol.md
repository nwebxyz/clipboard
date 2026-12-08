# Transfer protocol

How devices find each other, join a session, and move data. This document covers the flows. The byte-level wire
format and test vectors are added before the first release (see the last section).

Logic lives in [`@clipboard/protocol`](../packages/protocol/CLAUDE.md), encryption in
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

## Terms

| Term           | Meaning                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| **Session**    | A live, end-to-end encrypted sharing space owned by one **sender**. It exists only in the sender's tab.     |
| **Sender**     | The device that opened the session. It's the hub: it sees every member and every item.                      |
| **Receiver**   | A device that joined the session. It sees only the sender, the sender's items and the items it sent itself. |
| **Item**       | One thing in a session: a file, text, secret or clipboard.                                                  |
| **Session ID** | A short public ID such as `7Q4-KX9`, shown in the UI and in the session link. Not a secret.                 |

Every transfer happens inside a session: **add an item or invite a device → session opens → devices join → items
flow → session ends**.

## Item kinds

| Kind      | Notes                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| File      | One or more files. Large files are encrypted and uploaded in chunks.                                                                                                                                         |
| Text      | Plain text.                                                                                                                                                                                                  |
| Secret    | A password or token. Never previewed in lists. A receiver fetches and decrypts it once, on the first _Reveal_ or _Copy_; after that both work from memory until the session ends. Never saved on the device. |
| Clipboard | The sender's current clipboard (text, image or file reference).                                                                                                                                              |

## Sessions live in one browser tab

- A session and all its keys exist **only in the memory of the tab that opened it**. Nothing about it is written to
  local storage or IndexedDB.
- Two tabs in the same browser are two separate sessions, with different IDs and links.
- Reloading or closing the sender's tab ends the session. Reloading a receiver's tab makes that receiver leave; it
  can ask to join again with the link.
- There's no offline delivery. A device receives items only while it's a live member of an open session.

## Opening a session

A session opens the moment the sender does either of these:

- **adds an item** (drops, pastes or chooses it). The item is encrypted and starts uploading right away.
- **invites a device** from "On this network" or "My devices", even before any item is added.

When it opens, the sender's tab creates a session key pair and a random link secret, both in memory, and the API
assigns the session ID. The session link is `https://<host>/s/<session ID>#k=<link secret>`, also shown as a QR
code. The fragment (`#…`) is never sent to any server.

## Keys

Every member of a session, sender and receivers alike, creates its own **session key pair** in memory when it
joins. Public keys are exchanged when a device joins (see the next section).

- **A fresh content key per item.** The device adding an item encrypts it with a new random content key. The
  content key never leaves the device unwrapped.
- **Wrapped only to the devices meant to read it.**
  - An item the sender adds: its content key is wrapped to every current receiver's public key. When a receiver
    joins later, the sender wraps the keys of the existing items to it too.
  - An item a receiver adds: its content key is wrapped to the **sender's** public key only. Other receivers can't
    read it, and they aren't told it exists.
- The API stores ciphertext and wrapped keys. It never has a content key or a private key.

## Joining

There are three ways to join a session. In all of them, a device gets nothing (no wrapped key, no download) until
it's a member.

| Way                    | Who can be added                 | Who approves                                 | How public keys are checked                                       |
| ---------------------- | -------------------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| Pick "On this network" | Devices online from the same IP  | The **receiver** accepts the sender's invite | Relayed by the API (see [security](security.md#key-authenticity)) |
| Pick from "My devices" | The logged-in user's own devices | Nobody: they're on the same account          | Signed with each device's registered long-term key                |
| Session link or QR     | Anyone, anywhere                 | The **sender** approves each request         | Authenticated with the link secret from the URL fragment          |

The side that didn't start it approves: a device invited from a list accepts, and a sender approves whoever
opened the link. The number of receivers is limited by the **sender's tier** (`LIMIT_<TIER>_SESSION_MAX_DEVICES`).
When the session is full, invites and link approvals are refused with a clear message.

### Inviting a device on this network

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  S->>A: SubscribePresence (same public IP)
  R->>A: SubscribePresence
  A-->>S: Receiver is on this network
  S->>A: Invite Receiver to session + sender public key
  A-->>R: Invite (sender name, type, OS, number and kinds of items)
  R->>A: Accept + receiver public key
  A-->>S: Receiver joined
  Note over S: Wraps every item's content key to the receiver's public key
  S->>A: Wrapped keys
  A-->>R: Items ready
  R->>A: Download ciphertext
  Note over R: Unwraps, decrypts locally
```

### Adding one of my devices

No approval: both devices are on the same account. The invited device must be online and running clipboard.now
(the web app or the mobile app). It creates a session key pair and signs its public key with its long-term device
key; the sender checks the signature against the device keys registered to the account.

### Joining with the link or QR

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  Note over R: Opens /s/7Q4-KX9#k=… (fragment stays on the device)
  R->>A: Join request for 7Q4-KX9 + receiver public key + proof of the link secret
  A-->>S: Join request (receiver name, type, OS, IP)
  Note over S: Checks the proof. Shows Approve / Reject
  S->>A: Approve + sender public key + proof of the link secret
  A-->>R: Approved
  Note over R: Checks the sender's proof
  S->>A: Wrapped keys for every item
  A-->>R: Items ready
```

- The link stays valid for as long as the session is open. It can be used by several people; each one is
  approved separately. Join requests are rate-limited.
- The session ID alone isn't enough to join: without the link secret, a request can't be proven.
- Both sides show the session ID, so people can check they're in the same session.

## Sending items

- **The sender** can add items at any time. Each one goes to every current receiver, and to receivers who join
  later.
- **A receiver** can send items back to the sender only.
- **No new approval.** Joining a session means trusting it until it ends. Received files are never opened
  automatically, and secrets are shown only when tapped.
- **Everything is uploaded.** Every item, including those for devices on the same network, is uploaded as
  ciphertext and downloaded by its readers. Size limits apply to each item, using the uploader's tier.
- **Uploads start before anyone joins.** That's safe: the blob is encrypted with a content key nobody else has.

## Metadata

Item metadata is split into what the server needs and what only readers see.

| Visible to the API                                                | Encrypted, readable only by the item's readers |
| ----------------------------------------------------------------- | ---------------------------------------------- |
| Kind (file, text, secret, clipboard), size, number of files       | File names, MIME types                         |
| Upload time, which device added it, which devices may read it     | Text preview                                   |
| Session ID, member devices (name, type, OS), join and leave times | The content itself                             |

The encrypted metadata is a small header encrypted with the item's own content key, so a reader decrypts it as
soon as it has the key. Before joining, an invited device sees only what the API can see: who's inviting it and
the number and kinds of items.

## Activity log

Each device keeps a log of what happens in the session: join requests, devices joining and leaving, invites
declined, items added, items downloaded.

- **The sender's log** has everything in the session.
- **A receiver's log** has only what involves it: its own join, the sender's items, what it sent and downloaded.
- The log is built on the device from session events and its own actions. File names in it come from decrypted
  metadata. It's kept in memory only and cleared when the session ends. The API doesn't store a log.

## Session end

A session ends when the first of these happens:

1. **Idle:** `SESSION_IDLE_TTL` (default 10 minutes) passes with no activity. Activity is a device joining or an
   item being added; an upload in progress also counts. Activity resets the timer to the full `SESSION_IDLE_TTL`.
2. **Extended:** the sender can press _Extend_ at any time to reset the idle timer to the full `SESSION_IDLE_TTL`.
   Extending never adds more than that, and never goes past the maximum lifetime.
3. **Maximum lifetime:** `SESSION_MAX_LIFETIME` (default 24 hours) passes since it opened, regardless of
   activity or extensions.
4. **Ended by the sender:** the sender presses _End session_, or closes or reloads their tab.

A receiver can **leave** at any time, and the sender can **remove** a receiver. Neither ends the session. A
removed or departed receiver gets no keys for later items.

When a session ends, every device deletes its keys and its activity log, and the API deletes every blob in the
session. As a safety net, each blob is also stored with an expiry of its upload time + `SESSION_MAX_LIFETIME` +
`ITEM_STORAGE_GRACE` (default 20 minutes), so a missed clean-up can't keep it longer than that.

The API stores each session in Redis with a TTL that resets on activity, capped at the maximum lifetime. It knows
that a session exists, its members and when it's used. It never has a key.

## States

Session:

```
open ──► ended (idle | max lifetime | by sender | sender's tab closed)
```

Membership, for each receiver:

```
invited / requested ──► joined ──► left | removed
        │
        ├──► declined | rejected
        └──► expired        (no answer before the session ended)
```

Item:

```
uploading ──► ready ──► deleted (session end)
    ├──► failed
    └──► cancelled
```

## Wire format and test vectors

> **TODO before the first release.** Specify the envelope format (version byte, header, chunking), the encrypted
> metadata header, the session key pairs and how content keys are wrapped to them, the link-secret proofs, how own
> devices sign their session keys, the session link format and the session ID alphabet. Publish test vectors that
> every client implementation must pass.
