# Transfer protocol

How devices find each other, join a clipboard, and move data. This document covers the flows. The byte-level wire
format and the test vectors every client must pass are in the [last section](#wire-format-and-test-vectors).

Logic lives in [`@clipboard/protocol`](../packages/protocol/CLAUDE.md), encryption in
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

## Terms

| Term                  | Meaning                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clipboard**         | A live, end-to-end encrypted sharing space owned by one **owner**. It exists only in the owner's tab.                                                                 |
| **Owner**             | The device that started the clipboard. It's the hub: it sees every member and every item.                                                                             |
| **Member**            | A device that joined the clipboard. It sees only the owner, the owner's items and the items it sent.                                                                  |
| **Item**              | One thing in a clipboard: a file, text, image or secret.                                                                                                              |
| **Clipboard code**    | A public 6-character code such as `7Q4-KX9`, shown in the UI, the link and the QR. See [the code](#the-clipboard-code).                                               |
| **Confirmation code** | A 4-character code such as `K7Q2`, worked out by both devices from their keys and a random value from the owner. See [the confirmation code](#the-confirmation-code). |
| **Trusted device**    | One of the account's devices whose long-term key this device has checked. See [my devices](#my-devices-trusted-devices-join-automatically).                           |

Every transfer happens inside a clipboard: **add an item or invite a device → clipboard opens → devices join →
items flow → clipboard closes**.

In code, anything that reads or writes the operating system's clipboard (the browser Clipboard API, React Native
`Clipboard`) is called `systemClipboard`, never `clipboard`, so it can't be confused with our clipboards.

## Item kinds

| Kind   | Notes                                                                                                                                                                                                          |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File   | One file. Several chosen or dropped at once become one item each. Large files are encrypted and uploaded in chunks.                                                                                            |
| Text   | Plain text.                                                                                                                                                                                                    |
| Image  | An image, shown with an inline preview once decrypted.                                                                                                                                                         |
| Secret | A password or token. Never previewed in lists. A member fetches and decrypts it once, on the first _Reveal_ or _Copy_; after that both work from memory until the clipboard closes. Never saved on the device. |

Pasting (⌘V / Ctrl+V, or _Paste clipboard_) is a way to add an item, not a kind: what's pasted becomes a text,
image or file item.

## Everything goes through the cloud

Every item is encrypted on the device that adds it, uploaded as ciphertext and downloaded by its readers, even
when they're on the same network. There's no device-to-device transfer. "On this network" is only for finding
devices to invite.

## Clipboards live in one browser tab

How the API and clients carry this out (the live stream, owner state, closing) is in [clipboards.md](clipboards.md).

- A clipboard and all its keys exist **only in the memory of the tab that started it**. Nothing about its keys is
  written to local storage or IndexedDB.
- Two tabs in the same browser are two separate owners, with different clipboards.
- **Closing or reloading the owner's tab** (or the whole browser) ends the owner's part in the clipboard, because
  its keys are gone. What happens to the clipboard depends on whether anyone has joined:
  - **No members yet:** the clipboard closes at once.
  - **With members:** the clipboard stays open for them, with the owner **gone**. Members keep downloading the
    owner's items they already have keys for, until the clipboard closes by the usual rules (idle, maximum
    lifetime, or _Close clipboard_ from another device on the owner's account). Nothing new can happen: nobody
    can join, members can't send anything back (there's no owner key to wrap to), and pending invites and join
    requests expire. Members see "<owner> has left. You can still download what they shared until it closes."
- Reloading a member's tab makes that member leave; it can join again with the code or link, or, for the
  account's own devices, automatically.
- There's no offline delivery. A device receives items only while it's a live member of an open clipboard.
- The owner is **active** while its tab is open and connected to the API, and **inactive** while the tab is
  asleep or offline. An inactive owner's clipboard stays open until it goes idle or reaches its maximum lifetime;
  the idle timer keeps running. Members can still send items for the owner (they're wrapped to its public key and
  wait in storage), but nobody can join until the owner is active again, because joining needs the owner to
  exchange keys.
- **An inactive owner doesn't stop downloads.** The ciphertext and the wrapped keys are already with the API, so
  members keep downloading and decrypting every item they have a key for, for as long as the clipboard is open.
- **Closing revokes every member's access.** When the clipboard closes (for any of the reasons in
  [when a clipboard closes](#when-a-clipboard-closes)), the API stops issuing download URLs and deletes the blobs,
  so members can't start downloading anything more. A download already in progress may still finish normally.
- When the owner's tab closes or reloads, it tells the API (best effort), and the API closes the clipboard or
  marks the owner gone. If that message is lost, the owner looks inactive until the idle timeout closes the
  clipboard.

## Starting a clipboard

A clipboard opens the moment the owner does either of these:

- **adds an item** (drops, pastes or chooses it in the start area). The item is encrypted and starts uploading
  right away.
- **invites a device** from "On this network", even before any item is added.

When it opens, the owner's tab creates a clipboard key pair in memory and sends its public key to the API, which
assigns the clipboard code. The clipboard link is `https://<host>/#<code>`, such as `clipboard.now/#7Q4-KX9`, also
shown as a QR code. The code, the link and the QR are the same way in (see
[joining](#joining-with-the-code-link-or-qr)).

### How many clipboards

`LIMIT_<TIER>_MAX_CLIPBOARDS` caps how many clipboards one user is in at once, as owner or member. A clipboard
several of the user's devices are in counts once. Anonymous users have one (the default), enforced by the tab, and by the API per stream (see
[clipboards.md](clipboards.md#starting-a-clipboard)):
a second drop, paste, code or invite while they're in a clipboard asks them to log in, or to leave (or close) the
current one first. Clipboards started before login stay on that device and don't count toward the account. At
the limit, starting or joining shows a clear message; the account's own clipboards are always joined. Signed-in users start a new clipboard each time they use the start
area; inside an open clipboard, _Add more_ and its drop target add to that clipboard.

## Keys

Every member of a clipboard, owner and members alike, creates its own **clipboard key pair** in memory when it
joins. Public keys are exchanged when a device joins (see the next section).

- **A fresh content key per item.** The device adding an item encrypts it with a new random content key. The
  content key never leaves the device unwrapped.
- **Wrapped only to the devices meant to read it.**
  - An item the owner adds: its content key is wrapped to every current member's public key. When a member joins
    later, the owner wraps the keys of the existing items to it too.
  - An item a member adds: its content key is wrapped to the **owner's** public key only. Other members can't
    read it, and they aren't told it exists.
- The API stores ciphertext and wrapped keys. It never has a content key or a private key.

A content key per item, rather than one key for the whole clipboard, is what makes the last two rules hold: a
member's items stay readable by the owner alone, and a removed member gets no key for anything added after it
left. It costs one random key and one small wrap per reader.

## Joining

There are three ways to join a clipboard, and they all end the same way. A device gets nothing (no wrapped key,
no download) until it's a member, and the owner must be active. How the API and clients carry this out is in
[joining.md](joining.md).

**One membership per device.** A device is in a clipboard at most once, through one of its tabs. An invite reaches
every open tab of the device, and the first one to answer holds it; the device's other tabs show "Open in another
tab".

| Way                         | Who can join                      | The joining device does           | Who approves                    | How keys are checked                         |
| --------------------------- | --------------------------------- | --------------------------------- | ------------------------------- | -------------------------------------------- |
| Pick "On this network"      | Devices online from the same IP   | Presses _Accept_ on the invite    | The **invited device**          | Confirmation code, on both screens           |
| Clipboard code, link or QR  | Anyone, anywhere                  | Types the code, opens or scans it | The **owner**: _Approve_        | Confirmation code, on both screens           |
| My devices, already trusted | The account's own devices         | Nothing: joins automatically      | Nobody                          | The owner checks the member's signature      |
| My devices, new device      | An account device not yet trusted | Nothing: its request appears      | The **owner**: _Trust & accept_ | Confirmation code, then trusted from then on |

The side that didn't start it approves: a device invited from "On this network" accepts, and the owner approves
whoever used the code. **Only the owner invites**: a member can send to the owner alone, so a device it invited
couldn't receive anything from it. The number of members is limited by the **owner's tier**
(`LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`). Every member counts, including the account's other devices; only the owner
device doesn't. When the clipboard is full, invites, approvals and automatic joins are refused with a clear message
("This clipboard is full").

### The key exchange

Every way in is the same exchange, in the same order:

1. The owner's clipboard key pair exists from the moment the clipboard opens. The API keeps its public key with
   the clipboard.
2. The joining device receives the **owner's public key first**, with who the owner is (name, type, OS).
3. Only then does it create a **fresh** clipboard key pair for this attempt. It doesn't send the public key yet: it
   sends a **commitment**, a hash of it.
4. The owner's tab answers the commitment with a **random value** of its own, made for this attempt, without a
   click.
5. The joining device **reveals** its public key. The owner's tab checks that it matches the commitment.
6. Both devices now show the same **confirmation code**. The approving side approves (or, for an own device the
   owner trusts, the owner checks the device's signature and nobody needs to). For an invite, the owner then lets the
   device in too.
7. The owner wraps every item's content key to the new member's public key, and only to that key.

Each device runs steps 3 to 5 by itself, so the user sees no extra step. The order is what makes a short code work:
a dishonest server has to choose every fake key before it can see what the codes will be, so it can't pick keys whose
codes match, only retry. See [what a dishonest server can try](#what-a-dishonest-server-can-try).

### The confirmation code

Both devices work out a 4-character **confirmation code**, such as `K7Q2`, from the clipboard ID, both public keys
and the owner's random value (the ID, not the code, so _New code_ during a waiting join doesn't change it):

```
confirmation code = first 20 bits of SHA-256("clipboard.now confirm v1" ‖ clipboard ID ‖ owner public key ‖
                    member public key ‖ owner random value [‖ owner device signing key ‖ member device signing key]),
                    shown as 4 characters in the clipboard code's alphabet
```

The two long-term signing keys in brackets are added for every join between two of the account's own devices,
whether or not they trust each other (see [trusting a new device](#my-devices-trusting-a-new-device)).

- Each device computes it itself, from values it made or checked itself: the owner from its own key, its own random
  value and the revealed key it checked against the commitment; the joining device from the owner key it received,
  its own key and the random value it received. The API never sends the code and can't change what either screen
  shows.
- It's shown **only while a join waits** for approval, before the approving side presses its button: on the invite
  and on the owner's pending row for "On this network", and on the owner's join request and on the joining device's
  waiting card for a code, link or QR. On the owner's side it sits on the request line ("Lychee asks to join · check
  code 9HXW"); on the joining device it's the most prominent thing on the waiting card. Once the member has joined,
  it's no longer shown. For an invite, "waits" lasts until the owner presses _Let in_: the code stays on the owner's
  row until then, and the invited device keeps it after _Accept_.
- **Except between the account's own devices.** For a join between two of the account's devices, both sides show
  the code in normal weight, never highlighted, for as long as the clipboard is open: while the join waits, after
  joining, and also when the owner accepted the device by itself. The owner shows it on that device's row (the
  request row while it waits) and in the _Trust & accept_ pop-up, the joining device on the clipboard's card (its
  waiting card while it waits).
- A tooltip on the code explains it: the other screen shows the same code, and if it's different, reject (or
  cancel), because someone may be in between.
- Comparing it is **optional**. The codes match unless something between the two devices swapped a key.

### What a dishonest server can try

The API passes every key between the two devices, so a dishonest server can try to sit in the middle: hand the
joining device a key of its own instead of the owner's, and hand the owner a key of its own instead of the joining
device's. It would then hold a private key for each side and could read everything. The only thing that gives it
away is the confirmation code: each screen is made from a different pair of keys, so the two codes differ unless the
server can make them match.

**If the joining device sent its key straight away, the server could make them match:**

```
Owner (key O)              dishonest server                          Joining device
         ── O ───▶  keeps O, sends its own key X ───▶  receives X, makes key M
                                                       shows code(X, M)
         ◀── Y ───  keeps M, sends its own key Y ◀───  sends M
shows code(O, Y)
```

The joining device's code is fixed once it sends M, because it received X first. But the server chooses Y last,
after it has seen O, X and M, so it can keep making keys until code(O, Y) equals code(X, M). A 4-character code has
about a million values, so that takes about a million tries: minutes on a laptop. Sending the owner's key first
protects the joining device's half of the check, and nothing protects the owner's half.

**With the commitment, the server has to guess.** The same attack, step by step:

```
Owner (key O)              dishonest server                          Joining device
         ── O ───▶  sends its own key X ─────────────▶  receives X, makes key M
         ◀─ C(Y) ─  sends a commitment to its own Y ◀── sends a commitment C(M)
         ── R ───▶  sends a random value R′ of its own ▶ receives R′
         ◀── Y ───  reveals Y ◀──────────────────────── reveals M
shows code(O, Y, R)                                     shows code(X, M, R′)
```

| The server has to fix | Before it knows            | Because                                                 |
| --------------------- | -------------------------- | ------------------------------------------------------- |
| X                     | M                          | The joining device makes M only after it has X          |
| Y                     | the owner's random value R | The owner answers only after it has the commitment to Y |
| R′                    | M                          | The joining device reveals M only after it has R′       |

A commitment can't be opened as anything other than the key it was made from, so Y can't change after the owner
answers. When everything is revealed, the server can no longer change anything on either screen, and both codes
came out of values it fixed blind. They match by luck: about 1 in a million (32⁴). A miss shows two different codes.

**The commitment doesn't stop retries.** It stops the server from choosing a fake key that makes both codes match,
but not from retrying: the server can drop an attempt and start another, and each try is a fresh chance of about 1
in a million. About a million tries make a match likely, which a server could manage while a clipboard is open (up
to 24 hours). The devices don't count attempts: the owner's tab answers every request by itself, and invites and
own devices start by themselves. A join with a code, link or QR starts with a click, and the joining tab never
retries one by itself, but the server can retry on the owner's side instead. The API's waiting limit
(`CLIPBOARD_MAX_PENDING`) is the only bound, and a dishonest server doesn't have to keep to it.

Joins the owner accepts by checking the member's signature (own devices it trusts) don't depend on the code.

Someone who approves without comparing the codes is trusting the server for that join.

### Inviting a device on this network

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as API
  participant M as Member
  O->>A: Subscribe (same public IP)
  M->>A: Subscribe
  A-->>O: Member is on this network
  O->>A: Invite Member
  A-->>M: Invite (owner name, type, OS) + owner public key
  Note over M: Creates a fresh clipboard key pair
  M->>A: Commitment to its public key (not yet a member)
  A-->>O: Commitment
  O->>A: Random value
  A-->>M: Random value
  M->>A: Member public key
  A-->>O: Member public key
  Note over O: Checks it against the commitment
  Note over O,M: Both show the confirmation code (K7Q2)
  Note over M: Shows Accept / Decline next to the code
  M->>A: Accept
  A-->>O: Member accepted
  Note over O: "Kiwi accepted · check code K7Q2" · Let in
  Note over O: Wraps every item's content key to the member's public key
  O->>A: Wrapped keys
  A-->>M: Items ready
  M->>A: Download ciphertext
  Note over M: Unwraps, decrypts locally
```

The invited device runs the exchange as soon as the invite is on screen, so the owner's row ("Invited · K7Q2") shows
the same code while the invite waits. Sending the key doesn't make it a member: nothing is wrapped to it until it
accepts **and the owner lets it in**. Only the invited device accepts in the API, so without the owner's _Let in_ a
dishonest server could report a fake acceptance and receive every key. _Let in_ is where the owner's side of the
check happens. A signed-in owner picks which of its clipboards to invite the device to, or starts a new one. An
anonymous owner has only one, so _Invite_ adds to it or starts it.

### Joining with the code, link or QR

The code, the link and the QR are the same way in, with one flow. The link is the home page with the code in the
fragment, `https://<host>/#<code>` (`clipboard.now/#7Q4-KX9`), and the QR encodes the link. Opening the link fills
in the code, exactly as if it had been typed in "Receive", and the page then goes to that clipboard. There's no
secret in it: anyone with the code can ask to join, and the owner decides.

```mermaid
sequenceDiagram
  participant M as Member
  participant A as API
  participant O as Owner
  Note over M: Types 7Q4-KX9 in "Receive", opens the link or scans the QR
  M->>A: Look up 7Q4-KX9
  A-->>M: Owner name, type, OS + owner public key (or "closed" / "not found")
  Note over M: Creates a fresh clipboard key pair
  M->>A: Join request + commitment to its public key
  A-->>O: Join request (member name, type, OS, public IP) + commitment
  O->>A: Random value
  A-->>M: Random value
  M->>A: Member public key
  A-->>O: Member public key
  Note over O: Checks it against the commitment
  Note over O,M: Both show the confirmation code (K7Q2)
  Note over M: Waiting card: "Waiting for Mango to let you in · K7Q2"
  Note over O: Shows Approve / Reject next to the code
  O->>A: Approve
  A-->>M: Approved
  O->>A: Wrapped keys for every item
  A-->>M: Items ready
```

- The link opens the home page with that clipboard in the list, waiting for approval and then joined. There's no
  separate receiver page.
- The joining device shows who it's asking to join (owner name, type and OS) from the first step, so someone with a
  wrong code sees a stranger's device before anything happens.
- Several people can use the same code; each one is approved separately. Requests are rate-limited per IP, and each clipboard
  holds a limited number of waiting requests. A request must carry the current code, so _New code_ stops anyone
  with the old one.

### The clipboard code

- **6 characters**, shown as `7Q4-KX9`, from the 32-character Crockford base32 alphabet: the digits and the capital
  letters except `I`, `L`, `O` and `U`. Input is forgiving: it's case-insensitive, whitespace and dashes are ignored,
  `O` is read as `0`, and `I` and `L` as `1`. Anything else, `U` included, isn't a code. That's about a billion
  codes. The exact rules are in [the wire format](#the-clipboard-code-and-link).
- **Public.** The API sees the whole code and maps it to the clipboard. It's a way to find the clipboard, not a
  secret: the owner's approval and the confirmation code protect the join.
- **Random, never sequential**, so nobody can work out other open codes from their own. The API picks a code that
  is neither in use nor cooling down, and tries again if it is.
- **Lives with its clipboard.** It works for as long as the clipboard is open. The owner can press _New code_ at
  any time (for example, if it was shared too widely); the old code stops working at once.
- **Cool-down.** When a clipboard closes, or its code is replaced, the API keeps a tombstone of the code (the code
  only, nothing about the clipboard) for `CLIPBOARD_CODE_COOLDOWN` (default 7 days). During that time the code is
  never given to another clipboard, and anyone who uses it gets "This clipboard has closed. Ask for a new code."
  So someone with an old link can't land in a stranger's clipboard by mistake.

### My devices: trusted devices join automatically

Every device signed in to the same account sees **every open clipboard owned by one of the account's devices**,
whichever device started it, and joins each one on its own. Someone else's clipboard that one of my devices joined
as a member shows on that device only: my other devices never see or join it, so its owner's approval always holds.

**The joining device trusts the API here.** It joins every one by itself, whether or not it trusts the owner device,
and checks the owner's signature only when it does (see "A changed key" below). It gets the list of items, but
nothing downloads or reveals by itself. The owner device is the one that checks: it sends keys only to a device on
its trusted list whose signature checks out, or one its user pressed _Trust & accept_ for. What a dishonest server
can do with this is in [the security model](security.md#threat-model).

Each device keeps a **trusted devices** list: the long-term public keys of the account's other devices that it has
trusted, stored next to its own device key (IndexedDB on web, secure storage on mobile). Only public keys go in it.
The account's device list on the API says which devices exist; the trusted list says which of their keys this
device has checked.

When the owner device trusts the joining device, the join is automatic:

```mermaid
sequenceDiagram
  participant D as My device (member)
  participant A as API
  participant O as Owner (my other device)
  D->>A: Subscribe (signed in)
  A-->>D: Clipboard 7Q4-KX9: owner device, owner public key, owner's signature
  Note over D: If it trusts the owner device: checks the owner's signature with the trusted key
  Note over D: Creates a fresh clipboard key pair, signs it with its long-term key
  D->>A: Join request + commitment to its public key
  A-->>O: Join request from my device + commitment
  O->>A: Random value
  A-->>D: Random value
  D->>A: Member public key + signature
  A-->>O: Member public key + signature
  Note over O: Checks the key against the commitment,<br/>and the signature with the device's trusted key
  Note over O,D: Both show the confirmation code (K7Q2), in normal weight,<br/>made with both devices' long-term signing keys too
  Note over O: Adds it as a member, no approval
  O->>A: Wrapped keys for every item
  A-->>D: Items ready
```

- Each signature covers the device ID and the clipboard public key, so it can't be used for another device. The
  member's comes with its key, after the commitment. The
  member's also covers the clipboard ID (the ID, not the code, so _New code_ doesn't break it). The owner's can't,
  since the API makes the ID after the owner's key exists; the owner's clipboard key is fresh for each clipboard,
  so the key itself ties it to one clipboard.
- A rejected own device doesn't ask again by itself while that tab is open; a reload or another tab may ask once
  more. Its user can still join with the code, link or QR, which goes the same way as joining by itself.
- This counts as activity (see [closing](#when-a-clipboard-closes)).
- **Owner inactive:** the clipboard is listed with "Open clipboard.now on <owner device> so this device can join".
  The device joins as soon as the owner is active again, if the clipboard hasn't closed.
- **A changed key:** if a device on the trusted list shows up with a different long-term key, or its signature
  doesn't check out against the trusted key, the device that notices shows a warning ("Work MacBook's key has
  changed") and doesn't join or accept automatically. Its user can still join with the code. It can be trusted
  again only the way a new device is. The API never changes a registered device's key (a device with a new key
  registers under a new ID), so a known device showing a different key means the server isn't honest.

A clipboard started **before** its owner logged in stays on that device only: it isn't linked to the account, and
the account's other devices don't see it.

### My devices: trusting a new device

A device that isn't on the owner's trusted list (just logged in, or it made a new identity) still gets to the
clipboard on its own, but as a **request**: the owner confirms it once.

```mermaid
sequenceDiagram
  participant D as New device (member)
  participant A as API
  participant O as Owner (my other device)
  D->>A: Subscribe (signed in)
  A-->>D: Clipboard 7Q4-KX9: owner device, owner public key, owner's signature
  Note over D: Creates a fresh clipboard key pair, signs it with its long-term key
  D->>A: Join request + commitment to its public key
  A-->>O: Join request from a device this one doesn't trust yet + commitment
  O->>A: Random value
  A-->>D: Random value
  D->>A: Member public key + signature
  A-->>O: Member public key + signature
  Note over O,D: Both show the confirmation code (K7Q2),<br/>made with both devices' long-term signing keys too
  Note over D: Waiting card: "Waiting for Mango to trust this device · K7Q2"
  Note over O: Request row: "New device: Work MacBook" · Trust & accept / Reject
  O->>A: Trust & accept (after the "Trust this device?" pop-up)
  Note over O: Adds the device's long-term key to its trusted list
  A-->>D: Accepted
  O->>A: Wrapped keys for every item
  A-->>D: Items ready
```

- _Trust & accept_ opens a pop-up: "Trust this device? Work MacBook · macOS · Chrome is signed in to your account.
  Check that it shows the code K7Q2. Once trusted, it joins your clipboards on its own." with _Trust_ and _Cancel_.
  It names the device by its name, OS and browser, and shows the real check code.
- **The code covers the long-term keys.** Each device gets the other's long-term signing key from the account's device
  list, which comes from the API. The code is made from both of them as well as both clipboard keys, so if the server
  listed a key of its own for either device, the two screens show different codes.
- **Only the owner's side confirms.** The owner adds the new device's key when its user presses _Trust & accept_.
  The new device never adds the owner device's key by joining: a device's trusted list grows only through its own
  user's _Trust & accept_.
- After that, later clipboards Mango owns accept Work MacBook automatically. Clipboards Work MacBook owns still ask
  Mango in turn, until Work MacBook's user presses _Trust & accept_ for it once. Each pair of devices does this once
  each way.

## Sending items

- **The owner** can add items at any time. Each one goes to every current member, and to members who join later.
- **A member** can send items back to the owner only.
- **No new approval.** Joining a clipboard means trusting it until it closes. Received files are never opened
  automatically, and secrets are shown only when tapped.
- **Uploads start before anyone joins.** That's safe: the blob is encrypted with a content key nobody else has.
- Size limits apply to each item, using the uploader's tier.
- **Deleting.** The device that added an item can delete it, and the owner can delete any item in its clipboard.
  Its blob and wrapped keys go at once; a download already under way may finish.

How the API and clients carry this out (uploads in parts, signed URLs, wrapped keys for later members, deleting
blobs on time) is in [items.md](items.md).

## Metadata

Item metadata is split into what the server needs and what only readers see.

| Visible to the API                                                        | Encrypted, readable only by the item's readers |
| ------------------------------------------------------------------------- | ---------------------------------------------- |
| Kind (file, text, image, secret), size                                    | File names, MIME types                         |
| Upload time, which device added it, which devices may read it             | Text preview, image preview                    |
| The clipboard code, member devices (name, type, OS), join and leave times | The content itself                             |
| The account a signed-in owner's clipboard belongs to                      |                                                |

The encrypted metadata is a small header encrypted with the item's own content key, so a reader decrypts it as
soon as it has the key. Before joining, an invited device sees only who's inviting it: nothing about the items.

## Activity log

Each device keeps a log of what happens in each clipboard, a line for each:

- device asking to join, and each device joining (with the code, by accepting an invite, or on its own as one of the
  account's devices);
- member leaving, or removed by the owner;
- invite declined, request rejected, and waiting request or invite cancelled;
- item ready (once its upload is complete, not when it's added) and item deleted;
- download, once a reader has the whole item for the first time (it gives "Kiwi downloaded quarterly-report.pdf").
  Copying a text and revealing or copying a secret count too. One that failed or was cancelled isn't logged
  ([what "downloaded" means](items.md#downloading));
- new code (the owner's log only), and the clipboard closing, its last line before the log is cleared.

Which lines each device's log has:

- **The owner's log** has everything in the clipboard.
- **A member's log** has only what involves it: its own join, the owner's items, what it sent and
  downloaded, and the owner downloading what it sent.
- The log is built on the device from clipboard events and its own actions. File names in it come from decrypted
  metadata. It's kept in memory only and cleared when the clipboard closes. The API doesn't store a log.

## When a clipboard closes

A clipboard closes when the first of these happens:

1. **Idle:** `CLIPBOARD_IDLE_TTL` (default 10 minutes) passes with no activity. Activity is a device joining
   (including an automatic join) or an item being added; each progress report of an upload also counts
   ([what that means for slow uploads](items.md#adding-an-item)). Activity resets the timer to the full
   `CLIPBOARD_IDLE_TTL`.
2. **Extended:** the owner can press _Extend_ at any time to reset the idle timer to the full
   `CLIPBOARD_IDLE_TTL`. Extending never adds more than that, and never goes past the maximum lifetime.
3. **Maximum lifetime:** `CLIPBOARD_MAX_LIFETIME` (default 24 hours) passes since it opened, regardless of
   activity or extensions.
4. **Closed by the owner:** the owner presses _Close clipboard_, or closes or reloads their tab while **nobody has
   joined yet**. With members, closing the tab doesn't close the clipboard: the owner is gone and the members keep
   downloading until one of the other rules closes it (see
   [clipboards live in one browser tab](#clipboards-live-in-one-browser-tab)).
5. **Closed from another device on the account:** any device signed in to the owner's account can press _Close
   clipboard_. The API needs no key for this.

A member can **leave** at any time, and the owner can **remove** a member. Neither closes the clipboard, except that
when the owner is already gone, the last member leaving closes it. A removed or departed member gets no keys for later
items, and the API stops issuing it download URLs.

**Access ends with the clipboard.** From the moment a clipboard closes, the API refuses every request to download
from it, whoever asks, and no new download URL is issued. A download that had already started may finish normally:
its URL was issued while the clipboard was open, and the member keeps the key it needs until that download ends.
Then it deletes its keys like everyone else.

When a clipboard closes, every device deletes its keys (after any download in progress) and its activity log, and the API deletes every blob in the
clipboard. As a safety net, each blob is also stored with an expiry of its upload time + `CLIPBOARD_MAX_LIFETIME` +
`ITEM_STORAGE_GRACE` (default 20 minutes), so a missed clean-up can't keep it longer than that.

The API stores each clipboard in Redis with a TTL that resets on activity, capped at the maximum lifetime. It knows
that a clipboard exists, its members, its account (if any) and when it's used. It never has a key.

## States

Clipboard:

```
open ──► closed (idle | max lifetime | by owner | owner's tab closed with no members
                 | the owner was already gone and the last member left
                 | from another device on the account)
```

Owner presence, while open: `active ⇄ inactive ──► gone` (tab closed or reloaded with members; final). While the
owner is gone, members can only download.

Clipboard code: `in use ──► cooling down (CLIPBOARD_CODE_COOLDOWN) ──► free`. A code goes to cooling down when its
clipboard closes or the owner presses _New code_.

Membership, for each member (`Member.Status`; the transitions and who causes each are in
[joining.md](joining.md#a-member-entry)):

```
invited ──► pending ──► joined ──► left | removed
   │           │
   │           └──► declined | rejected | cancelled
   └──► declined | cancelled
a code request or an own device's request ──► pending
```

`pending` is a request nobody has decided yet, whether it came from an invite, a code or an own device. The ended
statuses (`declined`, `rejected`, `cancelled`, `left`, `removed`) are final: the API deletes the entry after
`PRESENCE_TTL`. While the owner is inactive, new requests and accepts are refused with `REASON_OWNER_INACTIVE`, and
the entries already waiting stay (see [joining.md](joining.md)).

Item:

```
uploading ──► ready ──► deleted   (by its uploader or the owner)
    ├──► failed      (the uploading tab is gone for good, or a member's item once the owner is gone)
    └──► cancelled   (by its uploader)
every item, in any state, goes when the clipboard closes
```

## Wire format and test vectors

This is format **version 1**. Two clients that follow it exactly can read each other's bytes, whatever language they're
written in. The test vectors in [`packages/crypto/vectors/v1.json`](../packages/crypto/vectors/v1.json) pin every
formula below, and **every client must pass them** (see [test vectors](#test-vectors)). The reference code is
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

Messages between clients and the API are Protobuf (`packages/proto`). This section covers only the bytes that are
encrypted, hashed or signed.

### Conventions

- **Bytes.** `‖` is plain concatenation, with no length prefixes and no separators. Strings are UTF-8. An ID (the
  clipboard ID, a device ID) is its text, never decoded into bytes.
- **Fixed sizes.** Apart from the clipboard ID, every field in a hash input or signed message has a fixed size: a key
  or the owner's random value is 32 bytes, a device ID is 26 characters. So each field has one reading. This holds
  within one form of the check code, with or without the signing keys. Those optional keys come last, so an input
  with them could only equal one without them if a fresh random value (the owner's nonce, or the joining device's new
  key) equalled a fixed signing key, and nobody can steer that.
- **Primitives.** SHA-256; HKDF-SHA256 (RFC 5869) with an empty salt and a 32-byte output; AES-256-GCM with 16-byte
  tags; X25519 (RFC 7748); Ed25519 (RFC 8032). In a browser that is WebCrypto alone.
- **Public keys travel raw.** A clipboard public key (X25519) and a device signing public key (Ed25519) are 32 bytes
  each. Private keys are made non-extractable.
- **The version byte.** A sealed header, a sealed body and a wrapped key each start with the byte `0x01`. A reader
  refuses any other value. A format change gets a new version byte.
- **Labels.** Each label below is mixed into exactly one hash, key derivation or signature, so a value made for one
  purpose can't be replayed as another. Changing a label is a format change: bump its `v1`.

  | Label                         | Used for                                        |
  | ----------------------------- | ----------------------------------------------- |
  | `clipboard.now header v1`     | The `info` of the header key                    |
  | `clipboard.now body v1`       | The `info` of the body key                      |
  | `clipboard.now wrap v1`       | The start of the `info` of a wrap key           |
  | `clipboard.now confirm v1`    | The start of the confirmation code's hash input |
  | `clipboard.now commit v1`     | The start of the commitment's hash input        |
  | `clipboard.now device v1`     | The start of the device ID's hash input         |
  | `clipboard.now owner key v1`  | The start of the message an owner signs         |
  | `clipboard.now member key v1` | The start of the message a member signs         |

- **Failures.** Opening a header, a body or a wrapped key returns the plaintext or fails with one error whose message
  is `Couldn't decrypt`, whatever went wrong: a wrong key or kind, tampering, truncation, a wrong version byte, a
  header that doesn't parse. The message never carries any plaintext, key or secret.

### The content key

A **content key** is 32 random bytes from the platform's secure random generator, made fresh for each item. Two AES-256
keys come from it, one for the header and one for the body:

```
header key = HKDF-SHA256(content key, salt = empty, info = "clipboard.now header v1")
body key   = HKDF-SHA256(content key, salt = empty, info = "clipboard.now body v1")
```

**A content key is used for exactly one encryption: one header and one body.** The body's nonces are chunk positions,
not random values, so a second body under the same key would repeat them, and repeating a nonce under AES-GCM breaks
both secrecy and integrity. Re-encrypting an item means a new content key and a new item. A part upload retried
after a dropped connection resends the ciphertext it already made, the same bytes: it never encrypts again. A part
sent again after `REASON_UPLOAD_INCOMPLETE`, whose bytes the tab no longer holds, is encrypted again from the file
and sent only if its bytes match the fingerprint (SHA-256) of its first send, so the same key and IV never send
different content.

### The encrypted header

```
sealed header = 0x01 ‖ nonce ‖ AES-256-GCM(header key, nonce, header bytes, additional data = kind)
```

- **Nonce:** 12 random bytes, new for each header.
- **Header bytes:** the Protobuf message `ItemHeader`
  ([header.proto](../packages/proto/clipboard/item/v1/header.proto)), encoded the usual way: fields in field-number
  order, a field with its default value (empty, zero) left out, and an `optional` field written whenever it's set,
  even when empty. The vectors cover fields 1 to 3.
- **Kind:** one byte, the `Item.Kind` number (1 file, 2 text, 3 image, 4 secret). It's authenticated, not stored. The
  reader gives the kind of the item it's opening, so a header can't be moved onto an item of another kind.
- **Size:** AES-GCM writes the ciphertext followed by a 16-byte tag, so a sealed header is 29 bytes (1 + 12 + 16) plus
  the header bytes.

### The encrypted body

The body is cut into 64 KiB pieces and each piece is sealed as its own chunk (the STREAM construction), so a large
file never has to be held in memory:

```
sealed body = 0x01 ‖ chunk 0 ‖ chunk 1 ‖ … ‖ last chunk
chunk i     = AES-256-GCM(body key, iv = i ‖ last, piece i)          (no additional data)
```

- **Pieces:** 65 536 bytes each. Only the last piece may be shorter. A body that is an exact multiple of 65 536 bytes
  has no extra empty chunk, and an empty body is one empty chunk. The output doesn't depend on how the input arrives
  (one byte at a time or all at once).
- **The IV** is 12 bytes: the chunk number `i` as an 11-byte big-endian integer, then one byte `last`, which is `0x01`
  on the final chunk and `0x00` on every other. Every IV under a body key is different, and a chunk can't move, repeat
  or be taken for the last one.
- **Each chunk** is its piece plus a 16-byte tag. The version byte appears once, at the start of the body.
- **The encrypted size** is known before the first byte is sent, and the uploader declares it:

  ```
  encrypted size = 1 + plaintext size + 16 × max(1, ⌈plaintext size / 65 536⌉)
  ```

  For example, 0 bytes become 17, 65 536 bytes become 65 553 (one chunk) and 65 537 bytes become 65 570 (two chunks).

- **Reading:** a reader opens a chunk as non-last only while more bytes follow it, and opens what remains at the end as
  the last chunk. A body that is cut at a chunk boundary therefore fails when its input ends, because the chunk before
  the cut was sealed as non-last. A body with no version byte, or a last chunk shorter than a tag, fails too.
- **Discard everything on a decryption failure.** A decrypt stream checks each chunk as it arrives and passes its
  plaintext on at once, so a reader can receive authentic early chunks and only then see a later chunk fail. When a
  chunk fails to open, or the body ends wrongly, a reader must treat everything it got from that download as
  unusable: don't show it, save it or use it, and delete the partial download.
- **A dropped connection may resume.** A connection that drops isn't a decryption failure. The reader may ask for the
  rest of the body with a byte range and carry on from the last chunk it opened whole. Chunk `i`'s ciphertext starts
  at byte `1 + i × 65 552` (the version byte, then `i` chunks of 65 536 + 16 bytes) and opens with IV `i`. Keep the
  plaintext of the chunks already opened and drop whatever was half received. The result is trusted only once the
  last chunk has opened: until then it is a partial download, not a finished item.

### Wrapped keys

A content key is wrapped to each reader with an X25519 shared secret:

```
shared secret = X25519(own private key, other public key)
wrap key      = HKDF-SHA256(shared secret, salt = empty,
                info = "clipboard.now wrap v1" ‖ clipboard ID ‖ uploader public key ‖ reader public key)
wrapped key   = 0x01 ‖ nonce ‖ AES-256-GCM(wrap key, nonce, content key)          (no additional data)
```

- **Uploader and reader.** The uploader is the device that wraps the key and the reader is the device it's wrapped
  for. The uploader uses its own private key and the reader's public key, the reader its own private key and the
  uploader's public key: both get the same shared secret. The `info` fixes the clipboard and the direction, so a
  wrapped key can't be opened in another clipboard, or the other way round between the same two keys.
- **Nonce:** 12 random bytes, new for every wrap. The wrap key is the same for every item between two keys in a
  clipboard, so a repeated nonce would break AES-GCM.
- **Size:** 61 bytes (1 + 12 + 32 + 16).
- **A low-order public key is refused.** If the other public key is a point of small order (such as `u = 0` or
  `u = 1`), the shared secret is all zeros whatever the private key, and anyone could open a key wrapped under it.
  Wrapping to such a key fails with an error that isn't `DecryptError`. That is the platform's own error when its
  X25519 refuses the key (Node's WebCrypto raises `OperationError` for `u = 0` and `u = 1`), and otherwise
  `RangeError('Invalid public key')`, when the shared secret comes out all zeros. Unwrapping fails with `DecryptError`,
  like any other bad wrapped key. A client must check the secret itself and not rely on the platform refusing.

Who wraps to whom is in [keys](#keys): the owner's items go to every member, a member's items to the owner only.

### The commitment and the confirmation code

These are the formulas of [joining.md](joining.md#the-signatures), repeated here exactly:

```
check code = first 20 bits of SHA-256("clipboard.now confirm v1" ‖ clipboard ID ‖ owner public key ‖ member public key ‖
             owner nonce [‖ owner device signing key ‖ member device signing key]),
             shown as 4 characters in the clipboard code's alphabet
commitment = SHA-256("clipboard.now commit v1" ‖ clipboard ID ‖ member public key)
```

The check code is the confirmation code of the flows above.

- **The commitment** is 32 bytes. The owner checks a revealed key by working out the commitment again and comparing,
  without stopping at the first byte that differs. A key that doesn't match is never approved.
- **The owner nonce** is the owner's random value for one join: 32 bytes from the platform's secure random generator.
- **The signing keys** in brackets are the two devices' raw Ed25519 public keys, owner's first. They are added for
  every join between two of the account's own devices, whether or not they trust each other.
- **Only the first 20 bits of the digest are used.** The code is 4 characters of 5 bits each, taken from the highest
  bit of the digest down:

  ```
  bits        = the first 20 bits of the digest (byte 0, byte 1 and the high 4 bits of byte 2)
  character j = alphabet[(bits >> (5 × (3 − j))) & 31]          for j = 0, 1, 2, 3
  ```

  The low 4 bits of byte 2 and every later byte are ignored. For example, a digest that starts `39 09 fe` is
  `0011 1001 0000 1001 1111 1110`. Its first 20 bits, in groups of 5, are `00111 00100 00100 11111`, which are 7, 4, 4
  and 31, so the code is `744Z`. (It's the first check code vector.)

### Signatures

```
Sign(owner device signing key, "clipboard.now owner key v1" ‖ owner device ID ‖ owner clipboard public key)
Sign(device signing key, "clipboard.now member key v1" ‖ clipboard ID ‖ device ID ‖ member clipboard public key)
```

The first is the owner's, the second a member's, as in [joining.md](joining.md#the-signatures).

- `Sign` is Ed25519 as in RFC 8032 (no pre-hash, no context) over exactly these bytes. A signature is 64 bytes.
- The device IDs are their 26-character text and the clipboard public keys are the raw 32 bytes.
- The member's signature covers the clipboard ID, not the code, so _New code_ doesn't break it. The owner's can't, for
  the reason given in [joining.md](joining.md#the-signatures).
- Checking a signature never throws: a wrong signature or a malformed key is just "not valid". The public key to check
  against comes from the device's trusted list, never from the API.

### The device ID

```
device secret = 32 random bytes, made once on the device
device ID     = first 16 bytes of SHA-256("clipboard.now device v1" ‖ device secret), base32
```

Here base32 is RFC 4648 in lowercase (`abcdefghijklmnopqrstuvwxyz234567`) without padding. The 128 bits make 26
characters, and the last one carries 3 bits followed by 2 zero bits. The ID is used as that text everywhere.
[devices.md](devices.md#the-device-secret-and-id) has how a device uses it.

### The clipboard code and link

- **The alphabet** is Crockford base32: `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. That's the digits and the capital letters in
  order, without `I`, `L`, `O` and `U`, so no two characters look alike. Value 0 is `0` and value 31 is `Z`. Clipboard
  codes and confirmation codes both use it.
- **A clipboard code** is 6 characters, 30 bits. Its canonical form is capital letters with no separator (`7Q4KX9`),
  and it's shown with a dash after the third character (`7Q4-KX9`). A new code takes 4 random bytes as one big-endian
  32-bit number and reads its first 30 bits, 5 per character from the highest bit.
- **Typed input is normalised, or rejected.** In this order:
  1. Remove every whitespace character and every ASCII `-` (U+002D). Whitespace is what JavaScript's `\s` matches:
     U+0009 to U+000D (tab, line feed, vertical tab, form feed, carriage return), U+0020 (space), U+00A0, U+1680,
     U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF.
  2. If anything left isn't an ASCII letter or digit, it isn't a code.
  3. Make letters capital, read `O` as `0` and read `I` and `L` as `1`.
  4. It must be exactly 6 characters, each in the alphabet. `U` isn't, and neither is anything else.

  The result is the canonical code. Nothing is half-accepted.

- **The link** is the origin without a trailing slash, then `/#`, then the code shown with its dash:
  `https://<host>/#7Q4-KX9`. The QR code encodes the link. To read one, everything after the first `#` is normalised
  as above. The host isn't checked, because a link is only a way to carry the code. Input without a `#` is read as a
  plain code.

### Test vectors

[`packages/crypto/vectors/v1.json`](../packages/crypto/vectors/v1.json) holds the vectors for device IDs, headers,
bodies (0, 1, 65 535, 65 536, 65 537 and 200 000 bytes), wrapped keys, commitments, check codes (with and without the
signing keys) and signatures.

- **Every client must pass them:** from the inputs, produce the same bytes, open every sealed value and check every
  signature. `@clipboard/crypto` does this in `src/vectors.test.ts`, and a client in another language does the same
  with its own code.
- **Every input is fixed,** so a run gives the same result every time. Every key, nonce and secret is given in hex.
  They were made as SHA-256(`"vector "` + an internal seed label) cut to size, and the label is not necessarily the
  entry's `name` (a header's content key, for example, comes from `header content key 0`). A body is `pattern(size)`,
  where byte `i` is `i % 251`. The header and wrapped key vectors include their nonce; a real client uses a random one.
  Every byte string is lowercase hex. A body of 0 or 1 bytes lists the whole sealed body, and a longer one lists its
  size, the SHA-256 of the sealed body and its first 64 bytes.
- **They come from an independent implementation,** [`make-vectors.ts`](../packages/crypto/scripts/make-vectors.ts),
  of this wire format. It uses `node:crypto` (and `node:fs` to write the file) and imports nothing from the package. A
  vector the package fails points at a real difference between the two.
- **To make them again:** `yarn workspace @clipboard/crypto vectors`. Do that only to add vectors, or for a protocol
  change that bumps a label's version, and never edit `v1.json` by hand. A change that alters an existing vector is a
  format change: it gets a new version. A format change that bumps a label's version writes a new `v2.json` and keeps
  `v1.json` until old clients expire. The script as written produces `v1.json` only.
