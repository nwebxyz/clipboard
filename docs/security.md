# Security model

## The promise

**Only the sender and the receiver can read what's sent.** Not the clipboard.now server, not the storage
provider, not the network. This holds for local transfers, remote transfers and cloud drop.

## Invariants

1. Plaintext content and content keys never leave the sending and receiving devices.
2. The server never learns a key or anything that lets it derive one.
3. The 6-character pairing code is never used as a key. It's low-entropy (about 30 bits: 31 symbols, 6 characters), so it's only used as
   the password in a PAKE, and it's short-lived, single-use and rate-limited.
4. A receiver gets nothing (no key, no download) until it's approved: by the sender for a code or QR, by the
   receiver for a device on this network. The sender may upload ciphertext early; it's useless without the key.
   Sessions between a user's own devices need no approval.
5. Local transfers never fall back to sending data through the cloud.
6. Plaintext, keys and secrets are never logged, put in error messages, or sent to analytics.
7. Stored items are deleted when their lifetime ends, or right after download where the tier says so.
8. Encryption uses audited primitives only (WebCrypto, `@noble/*`, `@scure/*`). No home-made crypto.

## Threat model

| Adversary                         | Can                                                   | Can't                                            |
| --------------------------------- | ----------------------------------------------------- | ------------------------------------------------ |
| The server operator (or a breach) | See metadata: device info, IPs, item sizes and timing | Read content, keys or secrets                    |
| Storage provider                  | See encrypted blobs and their sizes                   | Read content                                     |
| Network observer                  | See traffic to the API                                | Read content (TLS + E2E)                         |
| Someone guessing a code           | Try codes, slowly (rate limits, short TTL)            | Receive anything without sender approval         |
| A stranger on the same public IP  | See that a fruit-named device is online               | Send or receive without the other side accepting |

Out of scope: a compromised sender or receiver device.

## Metadata the server does see

Being honest about it: the server knows device names, types, OS, public IPs, when transfers happen, between
which devices, and how big they are. It doesn't know file names (encrypted inside the envelope) or content.

## Privacy of "On this network"

"Same network" means "same public IP", so people behind a shared IP (cafés, offices, carrier-grade NAT) can see
each other's devices. We reduce the impact:

- Every session needs the other side to accept (local) or the sender to approve (code or QR).
- Anonymous browsers show only a random fruit name, device type and OS. Nothing personal.
- Users can hide their device from the list (planned).

## Authentication

- Every API is either public or authenticated, and the contracts say which (`Public<Domain>Service`,
  `Auth<Domain>Service`). Handlers learn the caller (user + tier) only through the verification base classes.
- An invalid or expired token is rejected, never downgraded to anonymous.
- With `AUTH_VERIFIER=gateway`, the API trusts identity claims forwarded by an API gateway in a header, without
  checking a signature. This is only safe when the API can't be reached except through that gateway. Anyone who
  can reach the API directly could forge the header.

## Key handling

- QR flow: the secret is in the URL fragment, which browsers never send to servers.
- Code flow: PAKE, finished only after sender approval.
- Sessions: the session key (from PAKE, the QR secret or the local key exchange) is kept **in memory only** and
  deleted when the session ends (after `SESSION_IDLE_TTL` idle, `SESSION_MAX_LIFETIME`, by a user, or when a
  device reloads). It never encrypts content directly: every item has a fresh content key wrapped with it.
  When a code/QR session ends, the API deletes every blob not yet downloaded.
- Inside an open session, items arrive without a new approval: approving the session means trusting that
  device until it ends. Received files are never opened automatically, and secrets are shown only when tapped.
- Own devices: each device has a long-term key pair. Private keys stay on the device (non-extractable WebCrypto
  keys in IndexedDB on web, secure storage on mobile). Content keys are wrapped to recipients' public keys.

## Reporting

See [SECURITY.md](../SECURITY.md).
