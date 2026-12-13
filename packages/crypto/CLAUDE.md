# @clipboard/crypto — end-to-end encryption

> Status: built, on WebCrypto alone. It has the item envelope (header and chunked body), content-key wrapping,
> clipboard key pairs, the key commitment and check code, device IDs and signatures, and the test vectors. The exact
> bytes are specified in the [wire format](../../docs/transfer-protocol.md#wire-format-and-test-vectors), and every
> client must pass [`vectors/v1.json`](vectors/v1.json).

## Purpose

All encryption for clipboard.now, written once and used by every client (web, mobile). It guarantees the core
promise: **the server and storage only ever see ciphertext**, and each member can read only what's meant for
it.

## The invariants (never break these)

1. Plaintext content, file names and content keys never leave the devices that add or read an item.
2. The server never learns a private or content key (content, clipboard or device), or anything that lets it
   derive one. One exception: in a fake clipboard that looks like it comes from one of the account's own devices,
   the server holds the owner key pair, so it can derive the content keys of what a device sends back in it (see
   invariant 2 in [the security model](../../docs/security.md#invariants)).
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
  clipboard ID, both public keys and the owner's random value, plus both long-term signing keys when one of the
  account's own devices joins; see [the confirmation code](../../docs/transfer-protocol.md#the-confirmation-code)),
  and signing and checking a clipboard public key with a device's long-term key for "My devices".
- **Device keys** — each device creates a long-term key pair at registration, used only to sign its clipboard
  keys. Its public key is stored with the device.

Not this package's: the trusted devices list and key storage. Each app keeps its own device identity, trusted list
and device storage (the web app in `apps/web/src/client/identity.ts` and `apps/web/src/platform/indexedDbStore.ts`),
with the `TrustedDevice` type from `@clipboard/protocol`.

## Must not

- Roll its own primitives. Use audited implementations only: WebCrypto (`crypto.subtle`), and `@noble/*` /
  `@scure/*` for anything WebCrypto lacks (e.g. X25519 where unavailable).
- Log, serialise into errors or send to the server any plaintext, key or secret.
- Depend on a server, network or UI.

## May depend on

`@clipboard/proto-gen` (for envelope message types), audited crypto libraries. Nothing else.

## Commands

```sh
yarn workspace @clipboard/crypto test          # vitest, including the published test vectors
yarn workspace @clipboard/crypto typecheck
yarn workspace @clipboard/crypto vectors       # rewrites vectors/v1.json (see below)
```

`vectors` runs `scripts/make-vectors.ts`, an independent implementation of the
[wire format](../../docs/transfer-protocol.md#wire-format-and-test-vectors) that imports nothing from `src/` and uses
`node:crypto` (and `node:fs` to write the file). It writes [`vectors/v1.json`](vectors/v1.json), which
`src/vectors.test.ts` checks the package against. Run it only to add vectors, or for a protocol change that bumps a
label's version. Never edit the JSON by hand. A format change that bumps a label's version writes a new `v2.json` and
keeps `v1.json` until old clients expire; the script as written produces `v1.json` only.

## Conventions

- Every format change bumps an explicit version byte in the envelope, and keeps test vectors for old versions
  until they expire. A change that alters a vector in `vectors/v1.json` is a format change.
- Security-relevant changes need a second reviewer and an update to [`docs/security.md`](../../docs/security.md).
- Report suspected vulnerabilities privately, as described in [`SECURITY.md`](../../SECURITY.md).
