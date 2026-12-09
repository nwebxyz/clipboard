# Transfer protocol

How devices find each other, join a clipboard, and move data. This document covers the flows. The byte-level wire
format and test vectors are added before the first release (see the last section).

Logic lives in [`@clipboard/protocol`](../packages/protocol/CLAUDE.md), encryption in
[`@clipboard/crypto`](../packages/crypto/CLAUDE.md).

## Terms

| Term               | Meaning                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| **Clipboard**      | A live, end-to-end encrypted sharing space owned by one **owner**. It exists only in the owner's tab.       |
| **Owner**          | The device that started the clipboard. It's the hub: it sees every member and every item.                   |
| **Member**         | A device that joined the clipboard. It sees only the owner, the owner's items and the items it sent.        |
| **Item**           | One thing in a clipboard: a file, text, image or secret.                                                    |
| **Clipboard code** | A 6-character code such as `7Q4-KX9`, shown in the UI and in the clipboard link. See [the code](#the-code). |

Every transfer happens inside a clipboard: **add an item or invite a device → clipboard opens → devices join →
items flow → clipboard closes**.

In code, anything that reads or writes the operating system's clipboard (the browser Clipboard API, React Native
`Clipboard`) is called `systemClipboard`, never `clipboard`, so it can't be confused with our clipboards.

## Item kinds

| Kind   | Notes                                                                                                                                                                                                          |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File   | One or more files. Large files are encrypted and uploaded in chunks.                                                                                                                                           |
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

- A clipboard and all its keys exist **only in the memory of the tab that started it**. Nothing about its keys is
  written to local storage or IndexedDB.
- Two tabs in the same browser are two separate owners, with different clipboards.
- Reloading or closing the owner's tab closes the clipboard. Reloading a member's tab makes that member leave; it
  can join again with the code or link, or, for the account's own devices, automatically.
- There's no offline delivery. A device receives items only while it's a live member of an open clipboard.
- The owner is **active** while its tab is open and connected to the API, and **inactive** while the tab is
  asleep or offline. An inactive owner's clipboard stays open until it goes idle or reaches its maximum lifetime;
  the idle timer keeps running. Members can still send items for the owner (they're wrapped to its public key and
  wait in storage), but nobody can join until the owner is active again, because joining needs the owner to
  exchange keys.
- When the owner's tab closes or reloads, it tells the API (best effort). If that message is lost, the idle
  timeout closes the clipboard.

## Starting a clipboard

A clipboard opens the moment the owner does either of these:

- **adds an item** (drops, pastes or chooses it in the start area). The item is encrypted and starts uploading
  right away.
- **invites a device** from "On this network", even before any item is added.

When it opens, the owner's tab creates a clipboard key pair and a random link secret, both in memory, and the API
assigns the clipboard code. The clipboard link is `https://<host>/c/<first half>#c=<second half>&k=<link secret>`, shown as `clipboard.now/c/7Q4#KX9…` and as a QR
code. The fragment (`#…`) is never sent to any server.

### How many clipboards

`LIMIT_<TIER>_MAX_CLIPBOARDS` caps how many clipboards one user is in at once, as owner or member. A clipboard
several of the user's devices are in counts once. Anonymous users have one (the default), enforced by the tab:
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

There are four ways to join a clipboard. In all of them, a device gets nothing (no wrapped key, no download) until
it's a member, and the owner must be active.

| Way                    | Who can be added                 | Who approves                        | How public keys are checked                                       |
| ---------------------- | -------------------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| Pick "On this network" | Devices online from the same IP  | The **invited device** accepts      | Relayed by the API (see [security](security.md#key-authenticity)) |
| My devices (signed in) | The logged-in user's own devices | Nobody: they join automatically     | Signed with each device's registered long-term key                |
| Clipboard code (typed) | Anyone, anywhere                 | The **owner** approves each request | A PAKE keyed with the code's secret half                          |
| Clipboard link or QR   | Anyone, anywhere                 | The **owner** approves each request | Authenticated with the link secret from the URL fragment          |

The side that didn't start it approves: a device invited from "On this network" accepts, and the owner approves
whoever used the code or link. **Only the owner invites**: a member can send to the owner alone, so a device it
invited couldn't receive anything from it. The number of members is limited by the **owner's tier**
(`LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`). Every member counts, including the account's other devices; only the owner
device doesn't. When the clipboard is full, invites, approvals and automatic joins are refused with a clear message
("This clipboard is full").

### Inviting a device on this network

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as API
  participant M as Member
  O->>A: SubscribePresence (same public IP)
  M->>A: SubscribePresence
  A-->>O: Member is on this network
  O->>A: Invite Member to clipboard + owner public key
  A-->>M: Invite (owner name, type, OS, number and kinds of items)
  M->>A: Accept + member public key
  A-->>O: Member joined
  Note over O: Wraps every item's content key to the member's public key
  O->>A: Wrapped keys
  A-->>M: Items ready
  M->>A: Download ciphertext
  Note over M: Unwraps, decrypts locally
```

A signed-in owner picks which of its clipboards to invite the device to, or starts a new one. An anonymous owner
has only one, so _Invite_ adds to it or starts it.

### My devices: joining automatically

Every device signed in to the same account sees **every open clipboard owned by one of the account's
devices**, whichever device started it, and joins each one on its own. Someone else's clipboard that one of my
devices joined as a member shows on that device only: my other devices never see or join it, so its owner's
approval always holds.

- **Owner active:** the device creates a clipboard key pair, signs its public key with its long-term device key and
  asks to join. The owner checks the signature against the device keys registered to the account, adds it as a
  member and wraps every item's key to it. No approval. This counts as activity (see
  [closing](#when-a-clipboard-closes)).
- **Owner inactive:** the clipboard is listed with "Open clipboard.now on <owner device> so this device can join".
  The device joins as soon as the owner is active again, if the clipboard hasn't closed.

A clipboard started **before** its owner logged in stays on that device only: it isn't linked to the account, and
the account's other devices don't see it.

### The code

The clipboard code is 6 characters, shown as two halves such as `7Q4-KX9`:

- **The first half locates the clipboard.** The API sees it and maps it to the clipboard while it's open.
- **The second half is a password the API never receives.** It's never in a URL path either: the clipboard link
  carries only the first half in its path and puts the second half in the fragment, which browsers never send.
  It keys a PAKE (password-authenticated key exchange, from an audited library) between the joining device and
  the owner. The API relays the exchange but can't take
  part in it, so it can't swap in its own keys even though it knows the first half.
- A wrong code makes the exchange fail. After a small, fixed number of failed attempts the code stops working for
  that clipboard; the owner can press _New code_ to get another one (the link changes with it). Requests are also
  rate-limited.
- A request that passes the exchange still waits for the owner to approve it.

```mermaid
sequenceDiagram
  participant M as Member
  participant A as API
  participant O as Owner
  Note over M: Types 7Q4-KX9 in "Receive"
  M->>A: Join request for 7Q4 + PAKE message (keyed with KX9)
  A-->>O: Join request (member name, type, OS, IP) + PAKE message
  Note over O: Completes the PAKE. Shows Approve / Reject
  O->>A: Approve + PAKE reply + owner public key, authenticated with the PAKE key
  A-->>M: Approved
  Note over M: Completes the PAKE, checks the owner's key
  M->>A: Member public key, authenticated with the PAKE key
  O->>A: Wrapped keys for every item
  A-->>M: Items ready
```

### Joining with the link or QR

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as API
  participant M as Member
  Note over M: Opens /c/7Q4#c=KX9&k=… (fragment stays on the device)
  M->>A: Join request for 7Q4 + member public key + proof of the link secret
  A-->>O: Join request (member name, type, OS, IP)
  Note over O: Checks the proof. Shows Approve / Reject
  O->>A: Approve + owner public key + proof of the link secret
  A-->>M: Approved
  Note over M: Checks the owner's proof
  O->>A: Wrapped keys for every item
  A-->>M: Items ready
```

- The link opens the home page with that clipboard in the list, waiting for approval and then joined. There's no
  separate receiver page.
- The code and the link stay valid for as long as the clipboard is open. They can be used by several people; each
  one is approved separately.
- Both sides show the code, so people can check they're in the same clipboard.

## Sending items

- **The owner** can add items at any time. Each one goes to every current member, and to members who join later.
- **A member** can send items back to the owner only.
- **No new approval.** Joining a clipboard means trusting it until it closes. Received files are never opened
  automatically, and secrets are shown only when tapped.
- **Uploads start before anyone joins.** That's safe: the blob is encrypted with a content key nobody else has.
- Size limits apply to each item, using the uploader's tier.

## Metadata

Item metadata is split into what the server needs and what only readers see.

| Visible to the API                                                            | Encrypted, readable only by the item's readers |
| ----------------------------------------------------------------------------- | ---------------------------------------------- |
| Kind (file, text, image, secret), size, number of files                       | File names, MIME types                         |
| Upload time, which device added it, which devices may read it                 | Text preview, image preview                    |
| First half of the code, member devices (name, type, OS), join and leave times | The content itself                             |
| The account a signed-in owner's clipboard belongs to                          |                                                |

The encrypted metadata is a small header encrypted with the item's own content key, so a reader decrypts it as
soon as it has the key. Before joining, an invited device sees only what the API can see: who's inviting it and
the number and kinds of items.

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
4. **Closed by the owner:** the owner presses _Close clipboard_, or closes or reloads their tab.
5. **Closed from another device on the account:** any device signed in to the owner's account can press _Close
   clipboard_. The API needs no key for this.

A member can **leave** at any time, and the owner can **remove** a member. Neither closes the clipboard. A removed
or departed member gets no keys for later items.

When a clipboard closes, every device deletes its keys and its activity log, and the API deletes every blob in the
clipboard. As a safety net, each blob is also stored with an expiry of its upload time + `CLIPBOARD_MAX_LIFETIME` +
`ITEM_STORAGE_GRACE` (default 20 minutes), so a missed clean-up can't keep it longer than that.

The API stores each clipboard in Redis with a TTL that resets on activity, capped at the maximum lifetime. It knows
that a clipboard exists, its members, its account (if any) and when it's used. It never has a key.

## States

Clipboard:

```
open ──► closed (idle | max lifetime | by owner | owner's tab closed | from another device on the account)
```

Owner presence, while open: `active ⇄ inactive`.

Membership, for each member:

```
invited / requested ──► joined ──► left | removed
        │
        ├──► declined | rejected
        └──► expired        (no answer before the clipboard closed)
waiting (own device, owner inactive) ──► joined
```

Item:

```
uploading ──► ready ──► deleted (clipboard closes)
    ├──► failed
    └──► cancelled
```

## Wire format and test vectors

> **TODO before the first release.** Specify the envelope format (version byte, header, chunking), the encrypted
> metadata header, the clipboard key pairs and how content keys are wrapped to them, the link-secret proofs, the
> PAKE used with the code and its failed-attempt limit, how own devices sign their clipboard keys, the clipboard
> link format and the code alphabet. Publish test vectors that every client implementation must pass.
