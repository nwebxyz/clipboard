# Security model

## The promise

**Only the devices in a clipboard can read what's sent, and only what's meant for them.** Not the clipboard.now
server, not the storage provider, not the network, and not other members of the same clipboard.

One exception, for signed-in users: a device joins its own account's clipboards trusting the API. A dishonest API
could make a fake clipboard that looks like it comes from one of your devices, and read what you send back in it.
The owner side still protects itself. See [the threat model](#threat-model).

clipboard.now is built to work through parties you don't trust. Content is plaintext only on the device that adds
it and the devices it's meant for. Everything in between handles ciphertext (with the one exception above):

```mermaid
flowchart LR
  S["Sender's device<br/>plaintext, encrypts"]
  subgraph U["Untrusted: never sees plaintext or keys<br/>(one exception: see the API below)"]
    N["Network"]
    A["API and its operator"]
    B["Storage"]
  end
  R["Reader's device<br/>decrypts, plaintext"]
  S -- "ciphertext, wrapped keys" --> N --> A
  N --> B
  A -- "ciphertext, wrapped keys" --> R
  B -- "ciphertext" --> R
```

- **The network** sees TLS traffic to the API and storage. Even with TLS broken, it sees only ciphertext.
- **The API** routes encrypted headers and wrapped keys it can't open, and sees metadata (devices, IPs, item kinds,
  sizes, timing). A dishonest API trying to swap keys is caught by the check code or a trusted device's signature
  (invariant 4). One exception: for joins between the account's own devices, the joining device trusts the API
  (see [the threat model](#threat-model)).
- **Storage** holds encrypted blobs and sees their sizes. It never holds a key.

Each of these is a row in the [threat model](#threat-model) below, with what it can and can't do.

## Invariants

1. Plaintext content, file names and keys never leave the devices that add or read an item (for the one exception,
   where the server holds the owner key pair, see invariant 2).
2. The server never learns a key or anything that lets it derive one. One exception: in a fake clipboard that looks
   like it comes from one of your devices (see invariant 4), the server holds the owner key pair, so it can derive
   the content keys of what you send back in it.
3. A device gets nothing (no wrapped key, no download) until it's a member of the clipboard: accepted by the
   invited device for "On this network", approved by the owner for the code, link or QR, or accepted by the owner
   device for "My devices": by itself for a device on its trusted list, else after its user's _Trust & accept_.
4. Every public key a device uses is checked one of two ways: by a signature from a trusted device key, or by a
   confirmation code both screens show before anyone approves. A dishonest server must fix its fake keys before it
   can see the codes, so it can't choose keys that match; it can only retry until the codes match by luck. One
   exception: a device joining a clipboard of its own account uses the owner key the API gives it, and checks it
   only when it trusts the owner device. The code is shown, but nothing waits for it.
5. Every item has a fresh content key, wrapped only to the devices meant to read it. A member's items are wrapped
   to the owner alone, so members can't read each other's items.
6. Clipboard keys and activity logs live in tab memory only and are deleted when the clipboard closes.
7. Plaintext, keys, device secrets and secrets are never logged, put in error messages, or sent to analytics.
8. Every blob is deleted by the API when its clipboard closes or its item is cancelled, fails or is deleted, and in
   any case by its upload time + `CLIPBOARD_MAX_LIFETIME` + `ITEM_STORAGE_GRACE`.
9. Encryption uses audited primitives only (WebCrypto, `@noble/*`, `@scure/*`). No home-made crypto.
10. A blob is data. The server can't tell ciphertext from any other bytes, so an uploader can store anything up to the
    item's size. The server never runs, loads or interprets a blob: it only writes, reads, renames and deletes it,
    under a name it made itself (`clipboards/<clipboard id>/<item id>`, no extension). With `disk`, the files are
    readable by the API's own user only and never executable, and downloads go out as attachments a browser won't
    display.

## Threat model

| Adversary                                | Can                                                                                                                                                                                                                                                                                   | Can't                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The server operator (or a breach)        | See metadata: devices, accounts, IPs, item kinds, sizes and timing                                                                                                                                                                                                                    | Read content, file names, keys or secrets, except what you send back in a fake clipboard of your own account (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A dishonest server faking your clipboard | Make a fake clipboard that looks like it comes from one of your devices. For joins between the account's own devices the joining device trusts the API, so your device joins it by itself and lists its items, and anything you send back in that clipboard can be read by the server | Download anything to your device by itself; join a clipboard as a device your device trusts with another key or a bad signature (a warning, no join by itself); get keys from your real clipboards: the owner device sends them only to a device on its trusted list or one its user pressed _Trust & accept_ for                                                                                                                                                                                                                                                                            |
| A dishonest server swapping keys         | Get in the middle of a code, link, QR or network join if nobody compares the confirmation code; or retry until the codes match by luck: about a million tries, which it could manage while a clipboard is open                                                                        | Choose fake keys that make both codes match: it fixes them before it can see either code, so each try is a 1 in a million chance ([walk-through](transfer-protocol.md#what-a-dishonest-server-can-try))                                                                                                                                                                                                                                                                                                                                                                                      |
| A dishonest server adding a fake device  | Add a device to the account's list on the API, or list a key of its own for a real one                                                                                                                                                                                                | Be accepted into a clipboard by itself: a device the owner doesn't trust needs _Trust & accept_, and the check code covers both devices' long-term keys                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A dishonest server faking a join         | Tell the owner that a device joined or accepted an invite                                                                                                                                                                                                                             | Get any key for it: the owner tab wraps keys only to a key it approved, let in or checked the signature of                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Storage provider                         | See encrypted blobs and their sizes                                                                                                                                                                                                                                                   | Read content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Network observer                         | See traffic to the API                                                                                                                                                                                                                                                                | Read content (TLS + E2E)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Someone with the code, link or QR        | Ask to join, and see the owner's device name, type and OS                                                                                                                                                                                                                             | Receive anything without the owner's approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Someone guessing codes                   | Find an open clipboard now and then, within the rate limits                                                                                                                                                                                                                           | Join without the owner approving                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Someone with an old code                 | Try it after the clipboard closed                                                                                                                                                                                                                                                     | Land in another clipboard: the code isn't reused for `CLIPBOARD_CODE_COOLDOWN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Another member of the clipboard          | Read the owner's items                                                                                                                                                                                                                                                                | See other members or read what they sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| A stranger on the same public IP         | See that a fruit-named device is online                                                                                                                                                                                                                                               | Join without the owner inviting them and them accepting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Someone who knows another device's ID    | Invite it, see it listed                                                                                                                                                                                                                                                              | Act as it: the ID is a hash of a secret only that device has                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Someone flooding with anonymous devices  | Make device secrets for free; open streams, start clipboards, look up codes, ask to join and upload items up to the per-IP, per-stream and per-clipboard limits                                                                                                                       | Make the API store anything per secret, open more than `STREAM_MAX_PER_IP` streams or `LIMIT_ANONYMOUS_MAX_CLIPBOARDS` clipboards per stream, issue more than `RATE_LIMIT_CODES_PER_IP` codes, look up or ask to join past `RATE_LIMIT_LOOKUPS_PER_IP` and `RATE_LIMIT_JOINS_PER_IP`, leave more than `CLIPBOARD_MAX_PENDING` waiting joins on a clipboard, add more than `CLIPBOARD_MAX_ITEMS` items at once or `CLIPBOARD_MAX_UPLOADED_ITEMS` in all to a clipboard, upload past `RATE_LIMIT_UPLOAD_BYTES_PER_IP`, download past `RATE_LIMIT_DOWNLOAD_BYTES_PER_IP`, or reach the database |
| Someone who goes around the proxy        | Without `TRUSTED_PROXY_SECRET`: call the API at an address that skips its proxy and claim any public IP in `TRUSTED_IP_HEADER`, so get fresh per-IP limits on every call, get past `BLOCKED_IPS`, and list and invite the devices "On this network" of any IP                         | With it: get anything but a plain 403 without the secret, or anything from `GET /health` but a 200 ([going around the proxy](#going-around-the-proxy))                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A trusted device on the same account     | Join every clipboard the account owns automatically, close any of them                                                                                                                                                                                                                | Join someone else's clipboard that one of my devices joined                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Out of scope: a compromised owner or member device, or a compromised account (anyone logged in to the account is
one of "my devices").

## Limits of the format

- **A wrapped key doesn't bind the item ID.** It binds the clipboard ID and both public keys. A dishonest API could
  therefore show an item a second time, or under another ID, within the same clipboard and the same
  uploader-to-reader direction. It can't change the content.
- **AES-GCM doesn't commit to its key.** Someone who holds two keys can craft one ciphertext that opens under both.
  The API holds no keys, so it can't. An uploader can: it could wrap different content keys to different readers, so
  the same item opens to different content for each. Don't assume that every reader sees the same bytes.

## Metadata the server does see

Being honest about it: the server knows device names, types, OS, public IPs, the account a signed-in user's
clipboards belong to, clipboard members, when items are added and downloaded (also when a text is copied or a secret
revealed), their kinds and their sizes. It
doesn't know file names (encrypted in each item's metadata header) or content. See
[metadata](transfer-protocol.md#metadata).

**Everyone in a clipboard sees its idle timer move.** A device joining, an item, an upload's progress and the owner
pressing _Extend_ all reset it, and nothing says which it was or who did it. So a member can tell that someone is active
while another member uploads, but not who, or that there's an item.

A clipboard's owner also sees the public IP each join request came from, so it can tell a request from its own
network from one from elsewhere. No other device gets another device's IP: members see only the owner.

## Everything goes through storage

Every item is uploaded as ciphertext, even when owner and member are on the same network. Encryption happens
before upload, so this changes cost and speed, not who can read the content. Local discovery ("On this network")
is only for finding devices.

The API never carries the bytes: devices upload and download straight to and from storage with short-lived signed
URLs, so storage sees only ciphertext and the API sees only sizes. Blobs are deleted by the API: when the clipboard
closes, when an item is cancelled, fails or is deleted, and by a sweep at upload time + `CLIPBOARD_MAX_LIFETIME` +
`ITEM_STORAGE_GRACE` (within one `BLOB_SWEEP_INTERVAL`), driven by an expiry index that outlives the clipboard's
records, with a last pass that lists storage by age. Storage services' own lifecycle rules work in whole days and
run late, so they are only a backstop for when the API is down. On Google Cloud Storage, soft delete must be off
for the bucket, or "deleted" blobs are kept, as ciphertext, for 7 more days. See
[items.md](items.md#deleting-blobs-on-time).

With `STORAGE_DRIVER=disk`, the blobs sit on the API's own machine, so the folder must be outside anything a web server
serves and outside the API's code (invariant 10, and [self-hosting](self-hosting.md#storage)). With `s3` or `gcs`, the
bucket must be private, with no public access or website hosting
([setting up a bucket](items.md#setting-up-a-bucket)): only a URL the API signed reaches a blob.

## Key authenticity

Public keys reach other devices through the API, so a dishonest server could try to hand each side its own key
instead. Every key is checked one of two ways (flows in [joining](transfer-protocol.md#joining)), with one exception:
a device joining a clipboard of its own account uses the owner key the API gives it, and checks it only when it
trusts the owner device (the third point below):

- **Confirmation code** (code, link, QR, "On this network", and a new own device): both devices show a 4-character code
  made from the clipboard ID, both public keys and a random value from the owner while the join waits, before anyone
  approves. If the server swapped a key, the codes differ. The joining device receives the owner's key first, then
  commits to its own fresh key, gets the owner's random value, and only then reveals its key. So the server has to fix
  every fake key before it can see what either code will be, and can't search for keys that happen to match. It can
  still retry: it can drop an attempt and start another, each a fresh chance of about 1 in a million, and the devices
  don't count attempts, so about a million tries, which it could manage while a clipboard is open (up to 24 hours), make
  a match likely. A miss shows two different codes. For an invite, the owner also presses _Let in_ before its keys go
  out. The full case is in [what a dishonest server can try](transfer-protocol.md#what-a-dishonest-server-can-try).
  Comparing is optional, so this protects people who look. Someone who approves without looking is trusting the server
  for that join.
- **Trusted device signatures** ("My devices"): each device signs its clipboard key with its long-term device key,
  over its device ID (and, for a member, the clipboard ID). The owner device checks the member's signature against
  its own **trusted devices** list, not against the API's device list. A device is added to that list only when the
  owner's user presses _Trust & accept_ after a confirmation code that covers both devices' long-term keys, so the
  server can't add a fake device to the account, or swap a real device's key, and have it accepted on its own. A
  known device whose key changes gets a warning and has to be trusted again.
- **The joining side of "My devices" trusts the API.** A device joins every clipboard the API shows as owned by
  another device of its account by itself. It checks the owner's signature only when it trusts the owner device (a
  bad one, or another listed key, shows the changed-key warning and it doesn't join by itself). So a dishonest API
  could make a fake clipboard that looks like it comes from one of your devices: your device joins it and lists its
  items (nothing downloads by itself), and anything you send back in it can be read by the server. The owner side
  still protects itself: no device gets its keys without _Trust & accept_ or the trusted list.

The clipboard code itself is public: the API sees it, and the link (`clipboard.now/#7Q4-KX9`) carries it in plain
sight. It finds the clipboard. It doesn't prove anything, so nobody joins on the code alone: the owner approves.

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
- Every call carries the device secret in the `x-device-secret` header, and the API works out the device ID from
  it. The secret is a credential, not a key: it decrypts nothing. A request never carries the caller's own device
  or user ID. See [devices.md](devices.md).
- Listing an account's clipboards and closing one from another device are authenticated calls. The API checks
  that the clipboard belongs to the caller's account.
- With a cache Redis ([caching database reads](architecture.md#caching-database-reads)), the caller's tier and its
  device check come from copies of the database records, which hold nothing the database doesn't. The login token is
  still verified on every call. A change to a device drops its copy at once. A tier change applies up to
  `CACHE_USERS_TTL` later, and a device change made while the cache couldn't be reached up to `CACHE_DEVICES_TTL`
  later: until then, another account signing in on a device just removed from one is refused.
- With `AUTH_VERIFIER=gateway`, the API trusts identity claims forwarded by an API gateway in a header, without
  checking a signature. This is only safe when the API can't be reached except through that gateway. Anyone who
  can reach the API directly could forge the header.

## Operator switches

Two API variables let an operator react to abuse quickly. Changing either takes an API restart.

- **`BLOCKED_IPS`**: a comma-separated list of IPs and CIDR ranges (`203.0.113.7,198.51.100.0/24,2001:db8::/48`).
  A caller whose public IP matches is refused on every call, logged in or not, with `permission_denied` and
  `AccessError` `REASON_IP_BLOCKED`. The check runs right after the API reads the IP, before rate limits and
  before any Redis or database call, so a blocked caller costs no I/O. The web app says access from this network
  is blocked and stops calling the API, the stream included.
- **`ANONYMOUS_CREATE_DISABLED`**: when `true`, anonymous callers can't start clipboards (`CreateClipboard`) or add
  items (`CreateItem`). They get `permission_denied` with `AccessError` `REASON_LOGIN_REQUIRED`, and the stream's
  `Limits` event tells an anonymous tab up front (`create_disabled`), so the web app says anonymous sharing
  is temporarily unavailable and offers login before anyone picks a file. Presence, joining, downloading and
  clipboards that are already open keep working.

## Going around the proxy

Behind a proxy or CDN, the API takes the caller's public IP from `TRUSTED_IP_HEADER`, which the proxy sets. Every
per-IP limit, `BLOCKED_IPS` and "On this network" rest on that IP. If the API can also be reached without the proxy,
for example at a platform's own public URL (Cloud Run's `run.app` address), a caller there can put any IP in the header:
a new one on every call gets fresh per-IP limits each time, an IP that isn't blocked gets past `BLOCKED_IPS`, and
another network's IP lists that network's devices under "On this network" and lets the caller invite them.

- **`TRUSTED_PROXY_SECRET`**: the proxy adds a secret to every request it forwards, in `TRUSTED_PROXY_SECRET_HEADER`
  (`X-Proxy-Secret` by default), and the API refuses every request without it with a plain 403, no body and no CORS
  headers, then closes the connection. The check runs before CORS, the per-call pipeline and reading the body, so such
  a request costs no Redis or database call. The API compares the value in constant time and never logs it or puts it
  in an error message (invariant 7). Use at least 32 random visible ASCII characters (the API refuses fewer, or any
  other character, at startup), and change it if it leaks: calls are refused until the proxy and every API instance
  have the new one.
- **`GET /health`** answers 200 without the secret or a device secret, for a platform's probes and a load balancer's
  monitor. It reads nothing and returns nothing else.
- **Unset** (the default), nothing is checked. A server that can be reached only through its proxy, or that has no
  proxy, needs nothing new; without a proxy, leave `TRUSTED_IP_HEADER` unset too, so the API uses the connection's
  address.

## Key handling

- Clipboard key pairs and content keys are created in tab memory and never stored. Reloading the tab loses them:
  the owner is gone (the clipboard closes if nobody has joined, otherwise members can only download until it
  closes), and a member leaves.
- Logging in happens in a pop-up window, so it never reloads the tab and never loses a clipboard's keys.
- Inside a clipboard, items arrive without a new approval: joining means trusting the clipboard until it closes.
  Received files are never opened automatically, and secrets are shown only when tapped.
- Own devices: each device has a long-term key pair used only to sign its clipboard keys. Private keys stay on the
  device (non-extractable WebCrypto keys in IndexedDB on web, secure storage on mobile). The trusted devices list
  (other devices' long-term public keys) is stored next to it.
- Every join attempt uses a fresh clipboard key pair, so a failed or swapped attempt teaches nothing about the
  next one.
- A content key encrypts exactly one header and one body, and a new content key makes a new item. The primitives,
  the exact bytes of every encrypted, hashed and signed value and the test vectors are in the
  [wire format](transfer-protocol.md#wire-format-and-test-vectors).

## Reporting

See [SECURITY.md](../SECURITY.md).
