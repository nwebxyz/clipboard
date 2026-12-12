# @clipboard/crypto — end-to-end encryption

> Status: planned. This file defines the package and its invariants; code arrives with the first transfer
> feature. The exact primitives and wire format are specified in
> [`docs/transfer-protocol.md`](../../docs/transfer-protocol.md), with test vectors, before the first release.

## Purpose

All encryption for clipboard.now, written once and used by every client (web, mobile). It guarantees the core
promise: **the server and storage only ever see ciphertext**, and each member can read only what's meant for
it.

## The invariants (never break these)

1. Plaintext content, file names and content keys never leave the devices that add or read an item.
2. The server never learns a private or content key (content, clipboard or device), or anything that lets it
   derive one.
3. Every item has a fresh content key, wrapped only to the devices meant to read it: the owner's items to each
   member, a member's items to the owner alone.
4. E2E must be **convenient**: users never copy, paste or manage keys by hand.

## Owns

- **Envelope format** — encrypting and decrypting an item with a fresh random content key, plus a small
  encrypted metadata header (file name, type, text preview) under the same key. Large files are encrypted in
  chunks so they can stream.
- **Clipboard key pairs** — every member of a clipboard (see [transfer protocol](../../docs/transfer-protocol.md))
  creates its own key pair in memory when it joins, deleted when the clipboard closes or the tab reloads. Content
  keys are wrapped to the public keys of the devices meant to read them.
- **Key authenticity** — the commitment to a joining device's key, the 4-character confirmation code (a hash of the
  clipboard ID, both public keys and the owner's random value, plus both long-term signing keys for a new own
  device; see [the confirmation code](../../docs/transfer-protocol.md#the-confirmation-code)), and signing and
  checking a clipboard public key with a device's long-term key for "My devices".
- **Device keys** — each device creates a long-term key pair at registration, used only to sign its clipboard
  keys. Its public key is stored with the device.
- **Trusted devices** — the per-device list of the account's other devices' long-term public keys this device has
  trusted, kept next to its own device key. A key is added only through _Trust & accept_.
- **Key storage helpers** — interfaces for keeping a device's private key on the device (IndexedDB +
  non-extractable WebCrypto keys on web, secure storage on mobile). Platform adapters are injected.

## Must not

- Roll its own primitives. Use audited implementations only: WebCrypto (`crypto.subtle`), and `@noble/*` /
  `@scure/*` for anything WebCrypto lacks (e.g. X25519 where unavailable).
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
