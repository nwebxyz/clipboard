# Transfer protocol

How devices find each other, join a clipboard, and move data. This document covers the flows. The byte-level wire
format and test vectors are added before the first release (see the last section).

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
| My devices, already trusted | The account's own devices         | Nothing: joins automatically      | Nobody                          | Both devices sign their clipboard keys       |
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
6. Both devices now show the same **confirmation code**. The approving side approves (or, for trusted own devices,
   the signatures are checked and nobody needs to). For an invite, the owner then lets the device in too.
7. The owner wraps every item's content key to the new member's public key, and only to that key.

Each device runs steps 3 to 5 by itself, so the user sees no extra step. The order is what makes a short code safe:
a dishonest server has to choose every fake key before it can see what the codes will be. See
[what a dishonest server can try](#what-a-dishonest-server-can-try).

### The confirmation code

Both devices work out a 4-character **confirmation code**, such as `K7Q2`, from the clipboard ID, both public keys
and the owner's random value (the ID, not the code, so _New code_ during a waiting join doesn't change it):

```
confirmation code = first 20 bits of SHA-256("clipboard.now confirm v1" ‖ clipboard ID ‖ owner public key ‖
                    member public key ‖ owner random value [‖ owner device signing key ‖ member device signing key]),
                    shown as 4 characters in the clipboard code's alphabet
```

The two long-term signing keys in brackets are added when one of the account's devices joins and the two devices
don't trust each other yet (see [trusting a new device](#my-devices-trusting-a-new-device)).

- Each device computes it itself, from values it made or checked itself: the owner from its own key, its own random
  value and the revealed key it checked against the commitment; the joining device from the owner key it received,
  its own key and the random value it received. The API never sends the code and can't change what either screen
  shows.
- It's shown **only while a join waits** for approval, before the approving side presses its button: on the invite
  and on the owner's pending row for "On this network", on the owner's join request and on the joining device's
  waiting card for a code, link or QR, and on the request row, the _Trust & accept_ pop-up and the new device's
  waiting card for a new own device. On the owner's side it sits on the request line ("Lychee asks to join · check
  code 9HXW"); on the joining device it's the most prominent thing on the waiting card. Once the member has joined,
  it's no longer shown.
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

**Retries are counted by the devices, not the server.** The server could still start an attempt, see from the
values whether the codes will match, drop it and start another. It doesn't respect its own rate limits, so each
device keeps the count:

- **The owner's tab** answers commitments by itself only while fewer than 3 answered requests in the clipboard are
  still undecided by its user (waiting, or dropped before its user approved or rejected them). Past that, each new
  request shows _Show check code_, and the owner's tab answers it when that's pressed. The owner's tab knows which
  clipboards it owns, so the server can't make up more.
- **A joining tab** takes part in only one attempt at a time without a click, counted **across all clipboards**: the
  server names the clipboards, so it could make up a new one for every try. An attempt stops counting once the
  tab's own user acts on it (accepts, declines, cancels or trusts); one that ends any other way keeps counting. Past
  that, an invite or a new own device's card shows _Show check code_, and the tab runs the exchange when it's
  pressed. A join with a code, link or QR always starts with a click, and the tab never retries one by itself.

Joins checked by signatures (trusted own devices) don't depend on the code and don't count. Honest attempts rarely
end without the user acting, so these limits rarely show. With them, the server gets at most 3 codes from the owner
for a clipboard and 1 from a joining tab without anyone clicking, so a forged match succeeds about 3 times in a
million. Every further try needs a person to click, and shows them that an attempt failed.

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
in the code, exactly as if it had been typed in "Receive". There's no secret in it: anyone with the code can ask to
join, and the owner decides.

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

- **6 characters**, shown as `7Q4-KX9`, from a 32-character alphabet without look-alikes (no `0/O`, `1/I/L`). Input
  is case-insensitive, with or without the dash. That's about a billion codes.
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

Each device keeps a **trusted devices** list: the long-term public keys of the account's other devices that it has
trusted, stored next to its own device key (IndexedDB on web, secure storage on mobile). Only public keys go in it.
The account's device list on the API says which devices exist; the trusted list says which of their keys this
device has checked.

When both devices trust each other, the join is automatic:

```mermaid
sequenceDiagram
  participant D as My device (member)
  participant A as API
  participant O as Owner (my other device)
  D->>A: Subscribe (signed in)
  A-->>D: Clipboard 7Q4-KX9: owner device, owner public key, owner's signature
  Note over D: Checks the owner's signature with the owner device's trusted key
  Note over D: Creates a fresh clipboard key pair, signs it with its long-term key
  D->>A: Join request + commitment to its public key
  A-->>O: Join request from my device + commitment
  O->>A: Random value
  A-->>D: Random value
  D->>A: Member public key + signature
  A-->>O: Member public key + signature
  Note over O: Checks the key against the commitment,<br/>and the signature with the device's trusted key
  Note over O: Adds it as a member, no approval
  O->>A: Wrapped keys for every item
  A-->>D: Items ready
```

- Each signature covers the device ID and the clipboard public key, so it can't be used for another device. The
  member's comes with its key, after the commitment. The
  member's also covers the clipboard ID (the ID, not the code, so _New code_ doesn't break it). The owner's can't,
  since the API makes the ID after the owner's key exists; the owner's clipboard key is fresh for each clipboard,
  so the key itself ties it to one clipboard.
- An own device that was rejected doesn't ask again by itself for that clipboard, only when its user asks.
- This counts as activity (see [closing](#when-a-clipboard-closes)).
- **Owner inactive:** the clipboard is listed with "Open clipboard.now on <owner device> so this device can join".
  The device joins as soon as the owner is active again, if the clipboard hasn't closed.
- **A changed key:** if a device on the trusted list shows up with a different long-term key, the device that
  notices shows a warning ("Work MacBook's key has changed") and doesn't join automatically. It can be trusted
  again only the way a new device is. The API never changes a registered device's key (a device with a new key
  registers under a new ID), so a known device showing a different key means the server isn't honest.

A clipboard started **before** its owner logged in stays on that device only: it isn't linked to the account, and
the account's other devices don't see it.

### My devices: trusting a new device

A device that isn't on the other's trusted list (just logged in, or it made a new identity) still gets to the clipboard
on its own, but as a **request**: the owner confirms it once, and so does the new device.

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
  Note over D: Waiting card: "Waiting for Mango to trust this device · K7Q2" · Trust Mango
  Note over O: Request row: "New device: Work MacBook" · Trust & accept / Reject
  O->>A: Trust & accept (after the "Trust this device?" pop-up)
  Note over O: Adds the device's long-term key to its trusted list
  A-->>D: Accepted
  Note over D: Trust Mango pressed: adds the owner device's long-term key to its trusted list
  O->>A: Wrapped keys for every item
  A-->>D: Items ready
```

- _Trust & accept_ opens a pop-up: "Trust Work MacBook? Check that it shows K7Q2. Once trusted, it joins this
  account's clipboards on its own." with _Trust_ and _Cancel_.
- **The code covers the long-term keys.** Each device gets the other's long-term signing key from the account's device
  list, which comes from the API. The code is made from both of them as well as both clipboard keys, so if the server
  listed a key of its own for either device, the two screens show different codes.
- **Each side confirms for itself.** The owner adds the new device's key when its user presses _Trust & accept_. The
  new device adds the owner device's key only when its user presses _Trust Mango_ on its waiting card (it stays on
  the clipboard's card after joining until pressed). Being accepted isn't enough: that news comes from the API.
- After that, both devices are on each other's trusted lists, and later clipboards between them join
  automatically. Each pair of devices does this once. Until both have pressed, later clipboards between them still
  ask.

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

Each device keeps a log of what happens in each clipboard: join requests, devices joining and leaving, invites
declined, items added, items downloaded.

- **The owner's log** has everything in the clipboard.
- **A member's log** has only what involves it: its own join, the owner's items, what it sent and downloaded.
- The log is built on the device from clipboard events and its own actions. File names in it come from decrypted
  metadata. It's kept in memory only and cleared when the clipboard closes. The API doesn't store a log.

## When a clipboard closes

A clipboard closes when the first of these happens:

1. **Idle:** `CLIPBOARD_IDLE_TTL` (default 10 minutes) passes with no activity. Activity is a device joining
   (including an automatic join) or an item being added; an upload in progress also counts. Activity resets the
   timer to the full `CLIPBOARD_IDLE_TTL`.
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

A member can **leave** at any time, and the owner can **remove** a member. Neither closes the clipboard. A removed
or departed member gets no keys for later items, and the API stops issuing it download URLs.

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
open ──► closed (idle | max lifetime | by owner | owner's tab closed with no members | from another device on the account)
```

Owner presence, while open: `active ⇄ inactive ──► gone` (tab closed or reloaded with members; final). While the
owner is gone, members can only download.

Clipboard code: `in use ──► cooling down (CLIPBOARD_CODE_COOLDOWN) ──► free`. A code goes to cooling down when its
clipboard closes or the owner presses _New code_.

Membership, for each member:

```
invited / requested ──► joined ──► left | removed
        │
        ├──► declined | rejected
        └──► expired        (no answer before the clipboard closed)
waiting (own device, owner inactive) ──► joined | requested (not trusted yet)
```

Item:

```
uploading ──► ready ──► deleted   (by its uploader or the owner)
    ├──► failed      (the uploading tab is gone for good, or a member's item once the owner is gone)
    └──► cancelled   (by its uploader)
every item, in any state, goes when the clipboard closes
```

## Wire format and test vectors

> **TODO before the first release.** Specify the envelope format (version byte, header, chunking), the encrypted
> metadata header, the clipboard key pairs and how content keys are wrapped to them, the confirmation code
> (exact hash input encoding and the mapping to 4 characters), what own devices sign with their long-term keys,
> the clipboard link format and the code alphabet. Publish test vectors that every client implementation must pass.
