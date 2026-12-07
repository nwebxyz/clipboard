# Transfer protocol

How devices find each other, open a session, and move data. This document covers the flows. The byte-level wire
format and test vectors are added before the first release (see the last section).

Logic lives in [`@clipboard/protocol`](../packages/protocol/CLAUDE.md), encryption in
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

## Terms

| Term        | Meaning                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Pairing** | How two devices find each other: picking a device from the list, or redeeming a 6-character code or QR.                      |
| **Session** | An approved, end-to-end encrypted link between exactly two devices. Both sides can send any number of items while it's open. |
| **Item**    | One thing sent in a session: a file, text, secret or clipboard.                                                              |

Every transfer happens inside a session: **pair → approve → session open → send items (either direction) → session ends**.

## Item kinds

| Kind      | Notes                                                                                         |
| --------- | --------------------------------------------------------------------------------------------- |
| File      | One or more files. Large files are encrypted and sent in chunks.                              |
| Text      | Plain text.                                                                                   |
| Secret    | A password or token. Never previewed in lists; deleted on first read. Shown only when tapped. |
| Clipboard | The sender's current clipboard (text, image or file reference).                               |

## Opening a session

There are three ways to open a session. The first item may be chosen before the session opens; it's sent as soon
as the session is open.

| Way                    | Who                         | Who approves                            | Session key from                     | Data path                           |
| ---------------------- | --------------------------- | --------------------------------------- | ------------------------------------ | ----------------------------------- |
| Pick "On this network" | Anyone, same public IP      | The **receiver** accepts                | Key exchange relayed by the API      | Device to device (WebRTC, LAN only) |
| Pick from "My devices" | Logged-in user, own devices | Nobody: both devices are on the account | The devices' long-term key pairs     | Encrypted upload (cloud drop)       |
| 6-character code or QR | Anyone, anywhere            | The **sender** approves the receiver    | PAKE over the code, or the QR secret | Encrypted upload, then download     |

The side that didn't start the pairing is the one who approves: a receiver picked from a list accepts, and a
sender whose code was redeemed approves who redeemed it.

### Picking a device on this network

The API only relays signaling. Local sessions offer **host candidates only**, so data never leaves the LAN. If no
direct path exists, the session fails with a clear message instead of falling back to the cloud.

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  S->>A: SubscribePresence (same public IP)
  R->>A: SubscribePresence
  A-->>S: Receiver is on this network
  S->>A: Session request to Receiver + key exchange message
  A-->>R: Incoming request (sender name, type, OS, first item summary)
  R->>A: Accept + key exchange message
  A-->>S: Accepted
  Note over S,R: Session open: both share a session key the API can't know
  S->>A: WebRTC offer
  A-->>R: offer
  R->>A: answer
  A-->>S: answer
  S-->>R: Encrypted items over WebRTC DataChannel (LAN)
```

### Picking one of my devices

No approval and no key exchange: each device already has a long-term key pair, registered with its public key.
The session opens immediately. Items are cloud drop items: each item's content key is wrapped to the receiving
device's public key, and the item is stored until its tier lifetime ends. So the other device may be offline,
and an item stays readable after the session ends.

```mermaid
sequenceDiagram
  participant D1 as My device A
  participant A as API
  participant D2 as My device B
  D1->>A: Get my devices' public keys
  Note over D1: Encrypt item with a fresh content key,<br/>wrap the key to device B's public key
  D1->>A: Upload ciphertext + wrapped key
  A-->>D2: New item (via subscription, or on next start)
  D2->>A: Download ciphertext + its wrapped key
  Note over D2: Unwrap with its private key, decrypt
  A->>A: Delete at lifetime end
```

A device registered after an upload can't read that item. That's acceptable, since items expire within days.

### Redeeming a 6-character code or QR

The code uses digits and letters without look-alikes. It's valid for `PAIRING_CODE_TTL` and **single-use**: it's
used up when a receiver redeems it, whether the sender then approves or rejects. To let someone else in, the
sender shows a new code. Keys come from a PAKE run over the code; the code is never the key.

The QR code is the same flow, but it holds a URL whose **fragment** (`#…`) carries a full-strength secret.
Browsers never send the fragment to the server, so scanning gives the receiver the secret directly.

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  S->>A: CreatePairing → code ABC-DEF
  Note over S: Shows the code. May already upload<br/>the first item's ciphertext.
  R->>A: RedeemPairing(ABC-DEF) + PAKE message
  A-->>S: Join request (receiver name, type, OS, IP) + PAKE message
  S->>A: Approve + PAKE message
  A-->>R: Approved + PAKE message
  Note over S,R: Session open: both share a session key the API can't know
  S->>A: Wrapped content key for the first item
  A-->>R: Item ready
  R->>A: Download ciphertext
  Note over R: Unwraps the content key, decrypts locally
  A->>A: Delete blob (on download, or at lifetime or session end)
```

**Early upload.** To save time, the sender may start uploading the first item's ciphertext while waiting for a
receiver. That's safe: the blob is encrypted with a content key nobody else has. **A receiver gets nothing — no
key, no download — until the sender approves.** If the pairing is rejected or expires, the blob is deleted.

## Sending items in a session

- **Either side can send.** The receiver of the first item can send something back in the same session.
- **No new approval.** Items after the first arrive without asking; accepting the session covered them. Received
  files are never opened automatically, and secrets are shown only when tapped.
- **A fresh key per item.** Every item gets its own random content key, wrapped with the session key (in "My
  devices" sessions: with the receiving device's public key). The session key never encrypts content directly.
- **Same data path as the session.** A local session stays on the LAN; a code/QR session uploads ciphertext
  for the other side to download. Size limits apply to each uploaded item, using the uploader's tier.
- A local session may keep its WebRTC connection open between items or reconnect for each one; the session key
  stays the same either way.

## Session end

A session ends when the first of these happens:

1. **Idle:** `SESSION_IDLE_TTL` (default 10 minutes) passes since the last item finished. Starting or finishing
   an item resets the timer, and an item in progress keeps the session open.
2. **Maximum lifetime:** `SESSION_MAX_LIFETIME` (default 24 hours) passes since it opened, even if it's busy.
3. **Ended by a user:** either side presses _End session_.
4. **A device loses the session key:** session keys are kept in memory only, so reloading the page or killing
   the app ends the session. A short network drop doesn't, as long as the key is still in memory.

When a session ends, both devices delete the session key. For code/QR sessions, the API deletes every blob not
yet downloaded: without the session key it could never be decrypted. Items in "My devices" sessions are cloud
drop items and stay until their tier lifetime ends.

The API stores each session in Redis with a TTL that resets on activity. It knows a session exists, between
which devices, and when it's used. It never has the session key.

## States

Session:

```
requested ──► open ──► ended (idle | max lifetime | by user | key lost)
    │
    ├──► rejected
    └──► expired          (nobody redeemed or answered in time)
```

"My devices" sessions start in `open`.

Item, inside an open session:

```
sending ──► completed
   ├──► failed
   └──► cancelled
```

## Wire format and test vectors

> **TODO before the first release.** Specify the envelope format (version byte, header, chunking), the session
> key exchange and PAKE messages, how item content keys are wrapped with the session key, the QR URL format, and
> the pairing code alphabet. Publish test vectors that every client implementation must pass.
