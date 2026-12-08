# Security model

## The promise

**Only the devices in a session can read what's sent, and only what's meant for them.** Not the clipboard.now
server, not the storage provider, not the network, and not other receivers in the same session.

## Invariants

1. Plaintext content, file names and keys never leave the devices that add or read an item.
2. The server never learns a key or anything that lets it derive one.
3. A device gets nothing (no wrapped key, no download) until it's a member of the session: accepted by the
   receiver for a device on this network, approved by the sender for the link or QR, or on the same account for
   "My devices".
4. Every item has a fresh content key, wrapped only to the devices meant to read it. A receiver's items are
   wrapped to the sender alone, so receivers can't read each other's items.
5. Session keys and activity logs live in tab memory only and are deleted when the session ends.
6. Plaintext, keys and secrets are never logged, put in error messages, or sent to analytics.
7. Every blob is deleted when its session ends, and in any case by its upload time + `SESSION_MAX_LIFETIME` +
   `ITEM_STORAGE_GRACE`.
8. Encryption uses audited primitives only (WebCrypto, `@noble/*`, `@scure/*`). No home-made crypto.

## Threat model

| Adversary                         | Can                                                      | Can't                                                    |
| --------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| The server operator (or a breach) | See metadata: devices, IPs, item kinds, sizes and timing | Read content, file names, keys or secrets                |
| Storage provider                  | See encrypted blobs and their sizes                      | Read content                                             |
| Network observer                  | See traffic to the API                                   | Read content (TLS + E2E)                                 |
| Someone with the session ID only  | See that the ID exists                                   | Prove a join request without the link secret             |
| Someone with the session link     | Ask to join                                              | Receive anything without the sender's approval           |
| Another receiver in the session   | Read the sender's items                                  | See other receivers or read what they sent               |
| A stranger on the same public IP  | See that a fruit-named device is online                  | Join without the sender inviting them and them accepting |

Out of scope: a compromised sender or receiver device.

## Metadata the server does see

Being honest about it: the server knows device names, types, OS, public IPs, session members, when items are
added and downloaded, their kinds and their sizes. It doesn't know file names (encrypted in each item's metadata
header) or content. See [metadata](transfer-protocol.md#metadata).

## Everything goes through storage

Every item is uploaded as ciphertext, even when sender and receiver are on the same network. Encryption happens
before upload, so this changes cost and speed, not who can read the content. Local discovery ("On this network")
is only for finding devices.

## Key authenticity

Public keys reach other devices through the API, so how each one is checked matters:

- **Link or QR:** both sides prove they hold the link secret from the URL fragment, which the server never sees.
  The server can't swap in its own keys.
- **My devices:** each device signs its session key with its long-term device key. Those public keys are
  registered to the account through the server, so this relies on the server's device list being honest.
- **On this network:** keys are relayed by the API with no shared secret, so a malicious server could swap them.
  A short safety code shown on both screens, for people to compare, is planned.

## Privacy of "On this network"

"Same network" means "same public IP", so people behind a shared IP (cafés, offices, carrier-grade NAT) can see
each other's devices. We reduce the impact:

- Nobody joins a session without the sender inviting them and them accepting, or the sender approving a link.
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

- Session key pairs and content keys are created in tab memory and never stored. Reloading the tab loses them,
  which ends the session for the sender and makes a receiver leave.
- The link secret is in the URL fragment, which browsers never send to servers.
- Inside a session, items arrive without a new approval: joining means trusting the session until it ends.
  Received files are never opened automatically, and secrets are shown only when tapped.
- Own devices: each device has a long-term key pair used only to sign its session keys. Private keys stay on the
  device (non-extractable WebCrypto keys in IndexedDB on web, secure storage on mobile).

## Reporting

See [SECURITY.md](../SECURITY.md).
