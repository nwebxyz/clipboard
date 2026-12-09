# Security model

## The promise

**Only the devices in a clipboard can read what's sent, and only what's meant for them.** Not the clipboard.now
server, not the storage provider, not the network, and not other members of the same clipboard.

## Invariants

1. Plaintext content, file names and keys never leave the devices that add or read an item.
2. The server never learns a key or anything that lets it derive one.
3. A device gets nothing (no wrapped key, no download) until it's a member of the clipboard: accepted by the
   invited device for "On this network", approved by the owner for the code, link or QR, or on the same account
   for "My devices".
4. Every item has a fresh content key, wrapped only to the devices meant to read it. A member's items are wrapped
   to the owner alone, so members can't read each other's items.
5. Clipboard keys and activity logs live in tab memory only and are deleted when the clipboard closes.
6. Plaintext, keys and secrets are never logged, put in error messages, or sent to analytics.
7. Every blob is deleted when its clipboard closes, and in any case by its upload time + `CLIPBOARD_MAX_LIFETIME` +
   `ITEM_STORAGE_GRACE`.
8. Encryption uses audited primitives only (WebCrypto, `@noble/*`, `@scure/*`). No home-made crypto.

## Threat model

| Adversary                          | Can                                                                    | Can't                                                       |
| ---------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| The server operator (or a breach)  | See metadata: devices, accounts, IPs, item kinds, sizes and timing     | Read content, file names, keys or secrets                   |
| Storage provider                   | See encrypted blobs and their sizes                                    | Read content                                                |
| Network observer                   | See traffic to the API                                                 | Read content (TLS + E2E)                                    |
| Someone with half the code         | See that the clipboard exists                                          | Pass the key exchange without the second half               |
| Someone guessing the code          | Try a few codes before the code stops working                          | Join without the owner approving                            |
| Someone with the full code or link | Ask to join                                                            | Receive anything without the owner's approval               |
| Another member of the clipboard    | Read the owner's items                                                 | See other members or read what they sent                    |
| A stranger on the same public IP   | See that a fruit-named device is online                                | Join without the owner inviting them and them accepting     |
| Another device on the same account | Join every clipboard the account owns automatically, close any of them | Join someone else's clipboard that one of my devices joined |

Out of scope: a compromised owner or member device, or a compromised account (anyone logged in to the account is
one of "my devices").

## Metadata the server does see

Being honest about it: the server knows device names, types, OS, public IPs, the account a signed-in user's
clipboards belong to, clipboard members, when items are added and downloaded, their kinds and their sizes. It
doesn't know file names (encrypted in each item's metadata header) or content. See
[metadata](transfer-protocol.md#metadata).

## Everything goes through storage

Every item is uploaded as ciphertext, even when owner and member are on the same network. Encryption happens
before upload, so this changes cost and speed, not who can read the content. Local discovery ("On this network")
is only for finding devices.

## Key authenticity

Public keys reach other devices through the API, so how each one is checked matters:

- **Link or QR:** both sides prove they hold the link secret from the URL fragment, which the server never sees.
  The server can't swap in its own keys.
- **Code:** the second half of the code keys a PAKE between the joining device and the owner. The API sees only
  the first half, so it can relay the exchange but can't complete it with either side. It can't swap in its own
  keys without guessing the second half, and a wrong guess fails the exchange and counts against the code's
  small failed-attempt limit. The code is short, so this protection rests on that limit and on the owner
  approving each request.
- **My devices:** each device signs its clipboard key with its long-term device key. Those public keys are
  registered to the account through the server, so this relies on the server's device list being honest.
- **On this network:** keys are relayed by the API with no shared secret, so a malicious server could swap them.
  A short safety code shown on both screens, for people to compare, is planned.

The clipboard link carries only the first half of the code in its path (`/c/7Q4#c=KX9&k=…`). The second half and
the link secret are in the fragment, so neither the API nor whoever serves the web app ever sees them, not even in
logs.

## Privacy of "On this network"

"Same network" means "same public IP", so people behind a shared IP (cafés, offices, carrier-grade NAT) can see
each other's devices. We reduce the impact:

- Nobody joins a clipboard without the owner inviting them and them accepting, or the owner approving a code or
  link.
- Anonymous browsers show only a random fruit name, device type and OS. Nothing personal.
- Users can hide their device from the list (planned).

## Authentication

- Every API is either public or authenticated, and the contracts say which (`Public<Domain>Service`,
  `Auth<Domain>Service`). Handlers learn the caller (user + tier) only through the verification base classes.
- An invalid or expired token is rejected, never downgraded to anonymous.
- Listing an account's clipboards and closing one from another device are authenticated calls. The API checks
  that the clipboard belongs to the caller's account.
- With `AUTH_VERIFIER=gateway`, the API trusts identity claims forwarded by an API gateway in a header, without
  checking a signature. This is only safe when the API can't be reached except through that gateway. Anyone who
  can reach the API directly could forge the header.

## Key handling

- Clipboard key pairs and content keys are created in tab memory and never stored. Reloading the tab loses them,
  which closes the clipboard for the owner and makes a member leave.
- Logging in happens in a pop-up window, so it never reloads the tab and never loses a clipboard's keys.
- The link secret is in the URL fragment, which browsers never send to servers.
- Inside a clipboard, items arrive without a new approval: joining means trusting the clipboard until it closes.
  Received files are never opened automatically, and secrets are shown only when tapped.
- Own devices: each device has a long-term key pair used only to sign its clipboard keys. Private keys stay on the
  device (non-extractable WebCrypto keys in IndexedDB on web, secure storage on mobile).

## Reporting

See [SECURITY.md](../SECURITY.md).
