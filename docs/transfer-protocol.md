# Transfer protocol

How devices find each other, pair, approve and move data. This document covers the flows. The byte-level wire
format and test vectors are added before the first release (see the last section).

Logic lives in [`@clipboard/protocol`](../packages/protocol/CLAUDE.md), encryption in
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

## Item kinds

| Kind      | Notes                                                                 |
| --------- | --------------------------------------------------------------------- |
| File      | One or more files. Large files are encrypted and sent in chunks.      |
| Text      | Plain text.                                                           |
| Secret    | A password or token. Never previewed in lists; deleted on first read. |
| Clipboard | The sender's current clipboard (text, image or file reference).       |

## Transfer modes

| Mode       | Who                         | Data path                                       | Size limit          |
| ---------- | --------------------------- | ----------------------------------------------- | ------------------- |
| Local      | Anyone, same network        | Device to device (WebRTC, LAN only)             | none                |
| Remote     | Anyone, via code or QR      | Encrypted upload to storage, then download      | per tier (`config`) |
| Cloud drop | Logged-in user, own devices | Encrypted upload, downloadable until it expires | per tier            |

## Local transfer

The API only relays signaling. Local mode offers **host candidates only**, so data never leaves the LAN. If no
direct path exists, the transfer fails with a clear message instead of falling back to the cloud.

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  S->>A: SubscribePresence (same public IP)
  R->>A: SubscribePresence
  A-->>S: Receiver is on this network
  S->>A: Send transfer request to Receiver
  A-->>R: Incoming request (sender name, type, OS, item summary)
  R->>A: Accept
  A-->>S: Accepted
  S->>A: WebRTC offer + key exchange message
  A-->>R: offer
  R->>A: answer
  A-->>S: answer
  S-->>R: Encrypted data over WebRTC DataChannel (LAN)
```

## Remote transfer with a 6-character code

The code uses digits and letters without look-alikes. It's short-lived and single-use. Keys come from a PAKE run
over the code; the code is never the key. **Nothing is sent before the sender approves.**

```mermaid
sequenceDiagram
  participant S as Sender
  participant A as API
  participant R as Receiver
  S->>A: CreatePairing → code ABC-DEF
  Note over S: Shows the code
  R->>A: RedeemPairing(ABC-DEF) + PAKE message
  A-->>S: Join request (receiver name, type, OS, IP) + PAKE message
  S->>A: Approve + PAKE message
  A-->>R: Approved + PAKE message
  Note over S,R: Both now share a key the API can't know
  S->>A: Upload ciphertext (size checked against tier)
  A-->>R: Item ready
  R->>A: Download ciphertext
  Note over R: Decrypts locally
  A->>A: Delete blob (on download or at lifetime end)
```

## Remote transfer with a QR code

Same as the code flow, but the QR code holds a URL whose **fragment** (`#…`) carries the key-exchange secret.
Browsers never send the fragment to the server, so scanning gives the receiver the secret directly. The sender
still approves the receiver before uploading.

## Cloud drop (logged in)

```mermaid
sequenceDiagram
  participant D1 as My device A
  participant A as API
  participant D2 as My device B
  D1->>A: Get my devices' public keys
  Note over D1: Encrypt item with a fresh content key,<br/>wrap the key to each device's public key
  D1->>A: Upload ciphertext + wrapped keys
  A-->>D2: New item (via subscription)
  D2->>A: Download ciphertext + its wrapped key
  Note over D2: Unwrap with its private key, decrypt
  A->>A: Delete at lifetime end
```

A device registered after the upload can't read that item. That's acceptable, since items expire within days.

## Approval states

```
requested ──► approved ──► transferring ──► completed
    │             │               ├──► failed
    ├──► rejected └──► expired    └──► cancelled
    └──► expired
```

## Wire format and test vectors

> **TODO before the first release.** Specify the envelope format (version byte, header, chunking), the key
> exchange and PAKE messages, the QR URL format, and the pairing code alphabet. Publish test vectors that every
> client implementation must pass.
