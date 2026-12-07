# @clipboard/crypto — end-to-end encryption

> Status: planned. This file defines the package and its invariants; code arrives with the first transfer
> feature. The exact primitives and wire format are specified in
> [`docs/transfer-protocol.md`](../../docs/transfer-protocol.md), with test vectors, before the first release.

## Purpose

All encryption for clipboard.now, written once and used by every client (web, mobile). It guarantees the core
promise: **the server and storage only ever see ciphertext**, for local transfers, remote transfers and cloud
drop alike.

## The invariants (never break these)

1. Plaintext content and content keys never leave the sending and receiving devices.
2. The server never learns a key (content, session or device), a pairing secret or anything that lets it
   derive one.
3. The 6-character pairing code is **never used directly as a key**. It is low-entropy (about 30 bits), so code
   pairing runs a PAKE (password-authenticated key exchange) over it, and the result is only used after the
   sender approves.
4. E2E must be **convenient**: users never copy, paste or manage keys by hand.

## Owns

- **Envelope format** — encrypting and decrypting a transfer item (content + metadata such as file name and
  type) with a fresh random content key per item. Large files are encrypted in chunks so they can stream.
- **Session keys** — every session (see [transfer protocol](../../docs/transfer-protocol.md)) has one session
  key, agreed once when it opens:
  - QR code: the key or key-exchange secret travels in the URL fragment (see `@clipboard/protocol`).
  - 6-character code: PAKE over the code, finished after sender approval.
  - Device on this network: a key exchange relayed by the API, finished when the receiver accepts.
  - The session key is held in memory only (a non-extractable WebCrypto key on web) and deleted when the
    session ends. It never encrypts content directly: each item's fresh content key is wrapped with a key
    derived from it, separately per direction.
  - Logged-in user's own devices ("My devices" sessions): no session key. Each device creates a long-term key pair at registration. Its public key is
    stored with the device, and content keys are wrapped to the recipient devices' public keys. A device added
    after an upload can't read that upload; that's acceptable, because items expire within days.
- **Key storage helpers** — interfaces for keeping a device's private key on the device (IndexedDB +
  non-extractable WebCrypto keys on web, secure storage on mobile). Platform adapters are injected.

## Must not

- Roll its own primitives. Use audited implementations only: WebCrypto (`crypto.subtle`), and `@noble/*` /
  `@scure/*` for anything WebCrypto lacks (e.g. PAKE, X25519 where unavailable).
- Log, serialise into errors or send to the server any plaintext, key or secret.
- Depend on a server, network or UI.

## May depend on

`@clipboard/proto-gen` (for envelope message types), audited crypto libraries. Nothing else.

## Commands (planned)

```sh
yarn workspace @clipboard/crypto test          # vitest, including the published test vectors
yarn workspace @clipboard/crypto typecheck
```

## Conventions

- Every format change bumps an explicit version byte in the envelope, and keeps test vectors for old versions
  until they expire.
- Security-relevant changes need a second reviewer and an update to [`docs/security.md`](../../docs/security.md).
- Report suspected vulnerabilities privately, as described in [`SECURITY.md`](../../SECURITY.md).
