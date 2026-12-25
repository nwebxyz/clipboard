# Items

> **Status:** the contracts exist (`clipboard.item.v1`, in [packages/proto](../packages/proto/CLAUDE.md)). The web client
> and its in-tab mock implement this, and so does the API. The product rules are in
> [transfer-protocol.md](transfer-protocol.md#sending-items); this document is how the API and clients carry them
> out.

How an item gets from one device to the devices meant to read it: encrypted on the device, uploaded to storage in
parts, its content key wrapped for each reader, downloaded and decrypted on the reader. It builds on
[clipboards.md](clipboards.md) (the stream, the owner tab) and [joining.md](joining.md) (members and their keys).

## Summary

- **The API never carries the bytes.** It hands out short-lived signed URLs, and the device uploads and downloads
  straight to and from storage. With `STORAGE_DRIVER=disk` the API serves the same kind of URL itself.
- **Every kind is stored the same way.** A file, an image, a text and a secret are each encrypted into one blob
  and go through the same calls. A text or a secret is just a small blob, uploaded in one part. Only the encrypted
  header differs: a text's carries a short preview, a secret's carries none.
- **One file per item.** Choosing or dropping several files adds one item for each, each with its own key, blob
  and progress. The API never learns how many files went together. The web app uploads several items one after
  another.
- **An item exists from the moment its upload starts**, with its wrapped keys and its encrypted header (file name,
  type, a small preview). Readers see "IMG_2041.HEIC · uploading 40%" before the upload finishes.
- **Each tab gets its own view.** A tab sees an item only if it uploaded it or holds a wrapped key for it: the
  owner sees members' items, a joined member sees the owner's items. A member never learns that another member's
  items exist.
- **The owner's tab wraps keys for new members by itself.** When a member joins, the owner tab wraps every existing
  item's content key for it, uploads still running included.
- **Items get their own events** on the tab's one stream, separate from the clipboard's.
- **Blobs go when the clipboard closes.** The API deletes them, its sweep catches anything missed, and the bucket's
  own lifecycle rules are a last resort measured in days.

## What each store holds

```mermaid
flowchart LR
  subgraph Tab["In the tab (memory only)"]
    CK["clipboard key pair"]
    K["content key<br/>a fresh one per item"]
  end
  subgraph Redis["Redis (ephemeral)"]
    C["ClipboardRecord"]
    I["ItemRecord<br/>one per item,<br/>in a hash per clipboard"]
    P["PresenceRecord<br/>one per open stream"]
  end
  subgraph Storage["Object storage"]
    B["blob<br/>clipboards/(id)/(item)<br/>ciphertext only"]
  end
  I -. "clipboard, and the uploader's<br/>member entry in it" .-> C
  C -. "each side's stream" .-> P
  I -. "storage key" .-> B
  K -. "wrapped for each reader" .-> I
  K -. "encrypts" .-> B
```

| Where              | What                                                                                        | Who writes it      | How long                                                                |
| ------------------ | ------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------- |
| Tab memory         | The item's content key, and the plaintext while it's encrypted or decrypted                 | The client         | Until the clipboard closes or the tab reloads                           |
| Redis `ItemRecord` | Kind, size, encrypted header, state, progress, each reader's wrapped key and download times | The API            | With its clipboard, or until the item is deleted                        |
| Object storage     | The encrypted blob, one object per item (uploaded in parts, joined by storage)              | The client, signed | Until the clipboard closes or the item is deleted; the sweep's backstop |

The API never has a content key, a private key, a file name or a byte of plaintext, and writes nothing about items
to the database.

Besides the records, Redis holds plain counters and indexes of IDs for items:

| Where                  | What                                                                         | How long                                            |
| ---------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------- |
| Item index             | Item ID → clipboard ID, since most calls carry only an `item_id`             | The clipboard's maximum close time + `PRESENCE_TTL` |
| Item counts            | Per clipboard and uploader: items it has now, and items it ever created      | The same, or until the clipboard closes             |
| Ended item             | The `ItemRecord` without its header, wrapped keys and upload ID              | `PRESENCE_TTL` after it ended                       |
| Open-upload index      | Uploads still running, by when their tab was last confirmed online           | Until the upload ends                               |
| Blob expiry index      | Storage keys by deadline ([deleting blobs on time](#deleting-blobs-on-time)) | Until storage confirms the delete                   |
| Join and listing locks | Which instance is joining an item's parts, or doing the last pass by age     | While it joins, or until the next pass is due       |

**The uploader is worked out from the clipboard:** the owner tab for an item with no `member_id`, or the tab holding
that member entry. A reconnect moves both in the `ClipboardRecord`, so no item has to change.

## An item

```mermaid
stateDiagram-v2
  [*] --> UPLOADING: CreateItem
  UPLOADING --> READY: CompleteItem
  UPLOADING --> CANCELLED: CancelItem (the uploader)
  UPLOADING --> FAILED: the uploader's tab is gone
  READY --> DELETED: DeleteItem
  CANCELLED --> [*]
  FAILED --> [*]
  DELETED --> [*]
```

- **`UPLOADING`:** the item and its keys exist and the parts are going up. The uploader reports progress at most
  once a second, and each report counts as activity.
- **`READY`:** storage holds the whole blob. Readers can download it.
- **`CANCELLED`, `FAILED`, `DELETED`** are final. The API deletes the blob (or aborts the multipart upload), the
  header and the wrapped keys at once, and sends the final state once so every tab that saw the item can drop it and
  log it. Events carry only IDs, so what's left of the record stays `PRESENCE_TTL` for every instance to read the
  final state from. Calls treat the item as gone (`not_found`), and it has no place under `CLIPBOARD_MAX_ITEMS`.
- **The final state has no header and no key.** The tab keeps what it decrypted. It goes only to a tab that was sent the
  item before and is still the owner tab or a joined member.
- **An upload fails only when its tab is gone for good.** The content key lives only in the uploading tab. A
  dropped connection doesn't fail anything: a reconnect that passes `previous_stream_id` is the same tab and keeps
  its uploads. They fail when the tab leaves (`LeaveClipboards`), when a member leaves or is removed, or when the tab
  has been offline for `PRESENCE_TTL` with no reconnect taking it over. The close sweep finds those in the open-upload
  index, the way it ends open invites ([joining.md](joining.md)): it confirms each upload whose tab is online every
  `PRESENCE_TTL / 2` and fails one last confirmed 1.5 × `PRESENCE_TTL` ago, so it fails 1 to 1.5 × `PRESENCE_TTL`
  after its tab went offline.
- **When the owner is gone,** members' items are of no use: only the owner could read them. Their uploads fail
  and their ready items are deleted, and members can't send any more.
- **When the clipboard closes,** every item goes with it, whatever its state. There's no per-item event: the closed
  `Clipboard` event already tells every tab.
- **After a reconnect,** the tab drops every item it had and rebuilds the list from what the stream sends again, so
  an item that ended while it was away doesn't linger. Its log misses that ending, since it wasn't there.
- **If an item is gone without a final state to send** (the stream missed its events for longer than `PRESENCE_TTL`,
  say while Redis was away), the API ends the stream. The tab reconnects and rebuilds its list.

## Who sees what

| The tab is                                  | Items it sees                                           | `wrapped_key`   | `readers`        |
| ------------------------------------------- | ------------------------------------------------------- | --------------- | ---------------- |
| The owner tab                               | Its own items, and every member's items                 | For members'    | On its own items |
| A joined member tab                         | The owner's items it holds a key for, and its own items | For the owner's | On its own items |
| A member tab that left or was removed       | None (its keys are deleted)                             | None            | None             |
| Anyone else (waiting, other tab, not in it) | None                                                    | None            | None             |

- The uploader never gets a wrapped key for its own item: it already has the content key.
- `readers` tells an item's uploader who holds a key for it, who is downloading it for the first time and when each
  first had all of it ([downloading](#downloading)). On an owner's item that's each member with a key, which also
  lets the owner tab see which joined members still need one. On a member's item it's the owner alone, with an empty
  `member_id`. It gives "Downloaded by Kiwi" on the item and "Kiwi downloaded quarterly-report.pdf" in the log.
- **The owner tab keeps each member's name and public key** for as long as it holds that member's items, even
  after the member's entry ends and drops out of `Clipboard.members`. A key is wrapped with a key agreement between
  the uploader's and the reader's clipboard keys, so unwrapping a member's item takes the owner's private key and
  that member's public key.
- An invite doesn't show the number or kinds of items. The mockup doesn't use it, so the API doesn't send it.

## Adding an item

```mermaid
sequenceDiagram
  participant U as Uploading tab
  participant A as API
  participant S as Storage
  participant R as Reader tabs
  Note over U: New content key, encrypted header,<br/>key wrapped for each reader,<br/>exact encrypted size worked out
  U->>A: CreateItem(clipboard_id, kind, size, header, keys)
  Note over A: Clipboard open? Under the item size limit,<br/>CLIPBOARD_MAX_ITEMS, CLIPBOARD_MAX_UPLOADED_ITEMS<br/>and the upload bytes limit?
  A->>S: Start a multipart upload
  A-->>U: Item, part_size, part_count, first upload URLs
  A-->>R: Event: item (uploading)
  loop Each part, a few at a time
    U->>S: PUT part (signed URL, fixed size)
    U->>A: UpdateUploadProgress(uploaded_size), at most once a second
    A-->>R: Event: item (uploading 40%)
  end
  U->>A: GetUploadUrls(first_part, count), when it needs more
  U->>A: CompleteItem(item_id)
  A->>S: List the parts, check the total, join them
  A-->>U: Item (ready)
  A-->>R: Event: item (ready)
```

- **Two layers of splitting.** The envelope encrypts the file as a stream of small chunks, each with its own
  nonce and tag, so a large file is never held in memory. The encrypted stream is then cut into upload parts of
  `part_size` bytes. A part is just a slice of ciphertext. It isn't encrypted again and doesn't have to line up
  with the chunks. The exact chunk format goes in the [wire format](transfer-protocol.md#wire-format-and-test-vectors).
- **The size is known up front.** Each chunk adds a fixed overhead, so the uploader works out the exact encrypted
  size before it starts and declares it in `CreateItem`. The API checks it against the uploader's tier and works
  out the parts.
- **Every part is `ITEM_PART_SIZE`** except the last. `ITEM_PART_SIZE` can't be set below 5 MiB, the smallest
  part S3 and GCS accept, or above 16 MiB: the web app holds up to four parts in memory (about 64 MB) and refuses
  parts larger than 16 MiB, so a server can't make it allocate more. The API refuses a larger `ITEM_PART_SIZE` at
  startup (sizes in this document are powers of 1024).
- **The largest item is 10 GB,** which is also the open-source default for every tier's
  `LIMIT_<TIER>_MAX_ITEM_SIZE`. The API refuses a larger value at startup, and operators can set lower values per
  tier. At 16 MiB parts a 10 GB item has at most about 640 parts, well under the 10,000 S3 allows.
- **Each part's size is signed into its URL,** so storage refuses a bigger one, and the API only signs URLs for
  parts that exist. `CompleteItem` asks storage for the parts and checks that they add up to exactly `size`. If
  parts are missing, it returns `REASON_UPLOAD_INCOMPLETE` with their numbers in `missing_parts`, and the uploader
  sends those parts again, then completes again. A text or a secret keeps its ciphertext until its upload ends, so
  it sends those very bytes again. A file's part bytes go once their first upload succeeded, so the tab encrypts
  each listed part again from the file and sends it only if it matches the fingerprint of the part's first send:
  the same key and position must never encrypt different content. If the file changed meanwhile, the tab sends
  nothing more and cancels the item, and its card says "This file changed while it was sending. Send it again." If
  they add up to more (a storage service that didn't enforce the signed size), the API aborts the upload and the
  item fails.
- **The tab keeps each part in memory until storage has it,** so a failed part is sent again. With four parts in
  flight that's about 64 MB.
- **Progress is only for the progress bar.** The API stores the last number the uploader reported and nothing per
  part. Readers see it in the item's events.
- **A short text or a secret** fits in one part: `CreateItem` already returns its URL, so it takes three calls
  (create, upload, complete).
- **`CreateItem` counts as activity**, like every progress report. Nothing else about an upload does. A report that
  would move the idle close by less than `STREAM_EVENT_INTERVAL` doesn't write the clipboard.
- **A very slow upload can outlast the idle timer.** The web app reports whole parts, and sends four of 16 MiB at a
  time. With the defaults, below about 0.9 Mbps that's 10 minutes without a report, and the clipboard closes as idle.
  The owner can extend it. An operator expecting slow lines can raise `CLIPBOARD_IDLE_TTL` or lower `ITEM_PART_SIZE`.
- **One join at a time per item.** Joining a large item can outlast the connection: the API closes one that's silent for
  `PRESENCE_TTL`. The tab then calls `CompleteItem` again, and that call waits for the join already running. An upload
  that storage had joined already, though its answer got lost, becomes ready.
- **A lost response isn't retried.** If `CreateItem`'s response doesn't arrive, the tab finds its item on the
  stream by its `encrypted_header` (unique: encrypted with a fresh key) instead of creating a second one, the same
  way a lost `CreateClipboard` is handled.

### Whose keys go in `CreateItem`

- **The owner** passes one wrapped key for each **joined** member, never for a waiting one (a device gets nothing
  before it's a member). A member that joins later gets its key through `AddItemKeys`.
- **A member** passes one wrapped key, for the **owner**. Other members can't read it and are never told it
  exists.
- **A member can't send once the owner is gone** (`REASON_OWNER_GONE`): the owner's tab, and its private key, are
  gone for good, so nobody could ever read it. While the owner is only inactive, sending works and the owner reads
  it when its tab is back.

## A member joins after items were added

```mermaid
sequenceDiagram
  participant O as Owner tab
  participant A as API
  participant M as New member tab
  A-->>O: Event: clipboard (Kiwi: joined)
  Note over O: For each of its items without a key for Kiwi:<br/>wraps the content key to Kiwi's public key
  O->>A: AddItemKeys(clipboard_id, member_id, keys)
  Note over A: Owner tab? Kiwi joined? The owner's own items?
  A-->>M: Event: item (with Kiwi's wrapped key), one per item
  A-->>O: Event: item (readers now include Kiwi), one per item
```

- The owner tab does this by itself, with no click, as soon as it sees a member joined. It also covers uploads
  still running: the key doesn't depend on the bytes.
- An item created while the owner's view was a moment out of date may miss a key for a member that had just
  joined. The owner tab sees it in `readers` and fills it in with the same call.
- If the owner is gone, nobody can wrap keys any more. No one new can join then either
  ([joining.md](joining.md)).

## Downloading

```mermaid
sequenceDiagram
  participant R as Reader tab
  participant A as API
  participant S as Storage
  R->>A: GetDownloadUrl(item_id)
  Note over A: Holds a key? Item ready? Clipboard open?
  A-->>R: Download URL (short-lived, byte ranges allowed)
  A-->>A: Not downloaded yet: set this reader's downloading_since
  R->>S: GET (streamed)
  Note over R: Unwraps the content key, decrypts chunk by chunk<br/>as the bytes arrive, writes the plaintext to disk
  R->>A: EndDownload(item_id, completed)
  A-->>A: Clear downloading_since. Completed, the first time: set downloaded_at
  Note over A: The uploader sees "Downloaded by Kiwi"
```

- **One object, one URL.** Storage joined the parts when the upload completed, so the reader downloads a single
  stream and never joins anything by hand.
- **Byte ranges allow resuming.** If the connection drops at 60%, the reader may ask for a fresh URL and carry on
  from the last whole chunk: chunk `i` starts at byte `1 + i × 65 552` and opens with IV `i`. The web app doesn't
  resume: it starts a dropped download again from the first byte. The result is trusted only once the last chunk
  opens, and a chunk that fails to decrypt discards the whole download
  ([details](transfer-protocol.md#the-encrypted-body)).
- **"Downloaded" means the reader has all of it, decrypted.** The bytes go straight from storage, so the API never
  sees a download finish: the reader's tab says so with `EndDownload`, by itself. A file or an image counts once the
  whole of it is saved, a text once it's copied, a secret once it's revealed or copied. Only the first time counts.
- **A download that fails or is cancelled isn't one.** The tab says that too, and the uploader no longer sees it
  under way. A tab that goes away says nothing, so clients show "Kiwi is downloading" only while that device is
  active.
- **It's the reader's word.** The API can't check it: a dishonest reader can say it has an item it never fetched, or
  fetch one and say nothing. It's for people to read, and nothing else depends on it.
- **A report isn't lost with the connection.** The tab sends it again after a dropped connection, and one that was
  rate limited goes again with the clipboard's next update. A tab that closes before it got through has told nobody.
- **Downloads aren't activity.** They don't reset the idle timer. A member can download until the clipboard closes,
  owner gone or not.
- **Access ends with the clipboard, the item or the membership.** After any of those, the API issues no more URLs.
  A download already under way may finish: its URL was issued in time.
- **A secret is fetched once** and then revealed or copied from memory
  ([transfer-protocol.md](transfer-protocol.md#item-kinds)).
- **Writing a large file to disk** needs a streaming download in the browser (the File System Access API or a
  service worker). That's the web app's job, not the contracts'.

## Cancelling and deleting

```mermaid
sequenceDiagram
  participant T as Uploader or owner tab
  participant A as API
  participant S as Storage
  participant R as Other tabs that see it
  alt Still uploading (the uploader only)
    T->>A: CancelItem(item_id)
    A->>S: Abort the multipart upload
  else Ready (the uploader, or the owner for any item)
    T->>A: DeleteItem(item_id)
    A->>S: Delete the blob
  end
  A-->>T: Item (cancelled or deleted)
  A-->>R: Event: item (cancelled or deleted), sent once
  Note over A: Deletes the wrapped keys and the record
```

- **Who deletes:** the uploader, for its own items, and the owner, for any item in its clipboard, since it's the
  hub. A member can't delete the owner's items.
- **Only a ready item is deleted;** an upload is cancelled instead.
- **A deleted item frees its place under `CLIPBOARD_MAX_ITEMS`, but not under `CLIPBOARD_MAX_UPLOADED_ITEMS`,**
  which counts every item the uploader ever created in the clipboard, so uploading and deleting in a loop can't go
  on forever.
- **Both item limits count per uploader:** the owner, and each member, separately. A member can't use up the
  owner's room, and hitting a limit tells a member nothing about other members' items.
- **Leaving or being removed** deletes that member's wrapped keys, ends its downloads and fails its uploads still
  running. Its items that were already ready stay with the owner until they're deleted or the clipboard closes.

## Storage

Three drivers sit behind one interface in the API: `disk`, `s3` (any S3-compatible service: AWS S3, R2, MinIO,
RustFS) and `gcs` (Google Cloud Storage). Each one can:

- start a multipart upload and sign a URL for one part of a fixed size;
- list the uploaded parts, join them into one object, or abort;
- sign a download URL that allows byte ranges;
- delete one object, or everything under a prefix.

With `disk`, the API itself serves the signed URLs, on plain HTTP routes under `/blobs/` next to the RPCs:

- They start with `API_PUBLIC_URL`, the API's address as browsers reach it. A reverse proxy that sends only some paths to
  the API must send `/blobs/` too.
- They're signed with `STORAGE_DISK_SIGNING_SECRET`. By default (`"<random>"`) the API makes up a key when it starts. A
  restart then ends every URL handed out, and the web app asks for new ones.
- The signature is the only credential, as on S3. `BLOCKED_IPS` and `CORS_ORIGINS` apply as on every RPC.
- The folders and files it makes under `STORAGE_DISK_PATH` are for the API's own user only (700 and 600), and none is
  executable: a blob is data ([security invariant 10](security.md#invariants)).
- Only with `disk`. With `s3` or `gcs`, the bucket serves the URLs and the API serves nothing under `/blobs/`: a request
  there gets 404, and its preflight doesn't allow `PUT`.

A signed URL works only for the host it was signed for, so with `s3` the API and the browsers must reach storage at the
same address (`S3_ENDPOINT`).

`s3` and `gcs` are tested against stand-ins, not against the services. `gcs` hasn't been run against a real bucket yet.

### Setting up a bucket

The operator creates the bucket; the API never creates or configures one. It needs:

- **Private.** No public access, no public listing and no static website hosting: devices reach an object only through
  a URL the API signed, which expires. A public bucket serves a blob to anyone who has its key, and a listable one hands
  out every key ([security invariant 10](security.md#invariants)).
- **CORS** for the web app's origins (the ones in `CORS_ORIGINS`): methods `PUT` and `GET`, and the request header
  `Range`. Without it, browsers can't upload or download.
- **Permissions** for the API on the bucket: create, read, delete and list objects, and list and abort multipart uploads.
  The API only touches keys under `clipboards/`.
- **On GCS without a key file** (on Cloud Run, for example), Google signs each URL for the API: turn on the IAM Service
  Account Credentials API, and give the API's service account `roles/iam.serviceAccountTokenCreator` on itself.
- **Versioning off.** In a versioned bucket a delete keeps the old version, so the ciphertext outlives its clipboard.
- **The lifecycle rules** [below](#deleting-blobs-on-time), as a last resort.

MinIO finds a running upload only by its exact key, not by a prefix. So when a clipboard closes there, the parts of an
upload that was still running go with its second delete, up to `ITEM_UPLOAD_URL_TTL` later. The last pass by age finds
only finished objects there, so keep the rule that aborts incomplete uploads.

### Deleting blobs on time

A blob must be gone when its clipboard closes, and in any case by its upload time + `CLIPBOARD_MAX_LIFETIME` +
`ITEM_STORAGE_GRACE` ([security.md](security.md)). Storage services can't delete an object at an exact time: their
lifecycle rules work in whole days and run in the background, up to a day late. So the API keeps that promise
itself, and storage is a last resort:

1. **On close:** blobs live under `clipboards/<clipboard id>/`, and closing a clipboard deletes that prefix. A closed
   clipboard stays in the close-time index until its items are gone, so the close sweep finishes the job when the
   instance that closed it couldn't.
2. **On cancel, fail or delete:** the API aborts the upload or deletes the object at once. An item that was still
   uploading is deleted again `ITEM_UPLOAD_URL_TTL` later: until then, a part or a join already on its way could land.
   That second delete has its own entry in the index below, so it comes even when the first one failed.
3. **The sweep:** every blob's deadline (`blob_expires_at`) is also kept in a **blob expiry index**, a Redis
   sorted set of storage keys that doesn't expire with the clipboard. The API's sweep deletes every blob past its
   deadline and removes the entry only once storage confirms the delete, so a missed close, a failed delete or an
   item record that's already gone can't leave a blob behind. Each instance sweeps every `BLOB_SWEEP_INTERVAL`. When an
   item ends or its clipboard closes, its deadline becomes now, so a delete that failed is tried again by the next sweep.
4. **A last pass by age:** every `BLOB_LIST_INTERVAL`, one instance also lists storage itself (objects and incomplete
   multipart uploads, or file times on `disk`) and deletes anything older than `CLIPBOARD_MAX_LIFETIME` +
   `ITEM_STORAGE_GRACE`, in case Redis lost data. A blob that's still in the index keeps its deadline there.
5. **The bucket's own rules (recommended, set up by the operator, outside this repo):**
   - delete objects 2 days after they're created (24h20m rounded up to whole days);
   - abort incomplete multipart uploads after 1 day;
   - on GCS, turn **soft delete off** for the bucket. It's on by default and keeps "deleted" objects, billed and
     restorable, for 7 days. Everything stored is ciphertext, but a closed clipboard's blobs should really be gone.

The `gcs` driver also sets each object's `Custom-Time` to its `blob_expires_at`, so a bucket rule on
`daysSinceCustomTime` can be used instead of the object's age. `disk` has no lifecycle rules: the sweep and its last
pass do all of it.

## Keeping anonymous tabs from flooding the API

Following [the rule for anonymous use](../CLAUDE.md), everything an anonymous tab can make the API or storage hold:

| Action                           | What it stores                                                            | Bounded by                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `CreateItem`                     | One `ItemRecord` (header ≤ `ITEM_HEADER_MAX_SIZE`, keys ≤ 128 bytes each) | `CLIPBOARD_MAX_ITEMS` live and `CLIPBOARD_MAX_UPLOADED_ITEMS` ever, per uploader per clipboard           |
| Uploading                        | Up to `size` bytes in storage                                             | `LIMIT_ANONYMOUS_MAX_ITEM_SIZE` per item; `RATE_LIMIT_UPLOAD_BYTES_PER_IP`, counted at `CreateItem`      |
| Uploading and deleting in a loop | Storage writes                                                            | `CLIPBOARD_MAX_UPLOADED_ITEMS`; a cancelled or deleted item still counts toward the bytes limit          |
| Abandoned uploads                | Incomplete parts                                                          | Aborted on fail, cancel or close; the 1-day bucket rule as a backstop                                    |
| Bigger or extra parts            | Nothing                                                                   | The signed size of each part, URLs only for parts that exist, the total checked at `CompleteItem`        |
| `GetDownloadUrl`                 | Nothing (storage traffic)                                                 | `RATE_LIMIT_DOWNLOADS_PER_IP`; `RATE_LIMIT_DOWNLOAD_BYTES_PER_IP`, the item's size per URL; URL lifetime |
| `EndDownload`                    | Nothing new: one time on the caller's entry in the `ItemRecord`           | `RATE_LIMIT_PUBLIC_PER_IP`; the uploader hears only of a change, at most once per item per second        |
| Fetching one URL again and again | Nothing (storage traffic and operations)                                  | `ITEM_DOWNLOAD_URL_TTL` (download) or `ITEM_UPLOAD_URL_TTL` (re-sending a part, which overwrites it)     |
| Anything in the database         | **Nothing.** Never                                                        |                                                                                                          |

- **The upload bytes limit is per public IP for anonymous tabs** and per account for signed-in users, with a
  higher default. The declared `size` counts when the item is created, and nothing is given back on cancel,
  failure or delete.
- **At once, from one IP,** storage holds what anonymous tabs declared over the last blob lifetime: at most
  `RATE_LIMIT_UPLOAD_BYTES_PER_IP` per hour for up to 24h20m, so about 24 × 10 GiB = 240 GiB at the defaults.
  Everything goes when its clipboard closes.
- **A signed URL can't be single-use** on S3 or GCS: it can be fetched again until it expires. That's why each
  download URL is charged the item's full size, and why URLs are short-lived.
- **Redis per clipboard** holds at most `CLIPBOARD_MAX_ITEMS` live records per uploader. Each record is the header
  (8 KiB at most) plus one wrapped key (128 bytes at most) per reader, so an owner's item grows with the members:
  about 8 KiB + 128 bytes × members. Members are bounded by `LIMIT_<TIER>_CLIPBOARD_MAX_DEVICES`, or where that's
  `unlimited`, by `RATE_LIMIT_JOINS_PER_IP` and the owner approving each one ([joining.md](joining.md)).

### Configuration (lands with the API code, not with the contracts)

| Variable                           | Open-source default       | Suggested hosted value | What it does                                                                                                                              |
| ---------------------------------- | ------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`                   | `disk`                    | `gcs`                  | Gains `gcs`                                                                                                                               |
| `GCS_BUCKET`                       | —                         | —                      | The bucket when `gcs`. Credentials come from Google's standard environment                                                                |
| `API_PUBLIC_URL`                   | `http://localhost:<PORT>` | —                      | With `disk`: the API's address as browsers reach it, for signed URLs                                                                      |
| `STORAGE_DISK_SIGNING_SECRET`      | `"<random>"`              | —                      | With `disk`: signs URLs. `"<random>"` isn't a secret: it means a new random key at each start. Any other value has at least 32 characters |
| `BLOB_SWEEP_INTERVAL`              | `1m`                      | `1m`                   | How often each instance deletes the blobs that are due                                                                                    |
| `BLOB_LIST_INTERVAL`               | `1h`                      | `1h`                   | How often one instance lists storage for blobs that are too old                                                                           |
| `CLIPBOARD_MAX_ITEMS`              | `100`                     | `100`                  | Items each uploader has in a clipboard at once                                                                                            |
| `CLIPBOARD_MAX_UPLOADED_ITEMS`     | `300`                     | `300`                  | Items each uploader ever creates in a clipboard, ended ones included                                                                      |
| `ITEM_HEADER_MAX_SIZE`             | `8KB`                     | `8KB`                  | The encrypted header: file name, type, a small preview                                                                                    |
| `ITEM_PART_SIZE`                   | `16MB`                    | `16MB`                 | Upload part size (5MB to 16MB)                                                                                                            |
| `ITEM_UPLOAD_URL_TTL`              | `15m`                     | `15m`                  | How long an upload URL is valid                                                                                                           |
| `ITEM_DOWNLOAD_URL_TTL`            | `5m`                      | `5m`                   | How long a download URL is valid (a download already under way may finish)                                                                |
| `RATE_LIMIT_UPLOAD_BYTES_PER_IP`   | `10GB/1h`                 | `10GB/1h`              | Bytes anonymous tabs may declare per public IP                                                                                            |
| `RATE_LIMIT_UPLOAD_BYTES_PER_USER` | `100GB/1h`                | `100GB/1h`             | Bytes a signed-in user may declare, across all its devices                                                                                |
| `RATE_LIMIT_DOWNLOADS_PER_IP`      | `6000/1h`                 | `6000/1h`              | Download URLs per public IP                                                                                                               |
| `RATE_LIMIT_DOWNLOAD_BYTES_PER_IP` | `100GB/1h`                | `100GB/1h`             | Bytes anonymous tabs may download per public IP (item size per URL)                                                                       |

## Errors the client acts on

| Case                                                     | Code                  | Reason                                 | The client                                                                                                                                           |
| -------------------------------------------------------- | --------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Too many downloads, or the bytes limit                   | `resource_exhausted`  | none                                   | The download or the added item ends and says it's busy, and the person retries; the tab's own steps are sent again on the next snapshot or reconnect |
| The item is over the tier's size limit                   | `resource_exhausted`  | `ItemError` `REASON_TOO_LARGE`         | Names the file and the limits in `Limits` (`max_item_size`, and `login_max_item_size` when a login would send it); the tab checks before encrypting  |
| The caller has added too many items                      | `resource_exhausted`  | `ItemError` `REASON_ITEM_LIMIT`        | "You've added as many items as this clipboard allows."; `Limits` has both item limits                                                                |
| The owner is gone (a member sending)                     | `failed_precondition` | `ItemError` `REASON_OWNER_GONE`        | Hides _Send something back_                                                                                                                          |
| Parts are missing at `CompleteItem`                      | `failed_precondition` | `ItemError` `REASON_UPLOAD_INCOMPLETE` | Sends the parts in `missing_parts` again, then completes again; cancels the item if the file changed                                                 |
| Cancel a ready item, delete or download an uploading one | `failed_precondition` | none                                   | Shows the item's state from the next update                                                                                                          |
| The clipboard has closed                                 | `failed_precondition` | `ClipboardError` `REASON_CLOSED`       | Drops the clipboard                                                                                                                                  |
| The item is gone (deleted, cancelled)                    | `not_found`           | none                                   | Reopens its stream, and drops the item once the stream confirms it's gone                                                                            |
| Not the side that may do this                            | `permission_denied`   | none                                   | Hides the action                                                                                                                                     |

`REASON_ITEM_LIMIT` covers both `CLIPBOARD_MAX_ITEMS` and `CLIPBOARD_MAX_UPLOADED_ITEMS`, counted for the caller only.

## Contracts

```
packages/proto/clipboard/item/v1/
  item.proto            Item (Kind, State, Reader), ItemRecord (Reader) for Redis, WrapAlgorithm
  errors.proto          ItemError (reason, missing_parts)
  public_service.proto  PublicItemService
packages/proto/clipboard/stream/v1/
  stream.proto          Event gains item
```

| Service             | RPC                    | Request → response                                             | Who may call                                         |
| ------------------- | ---------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| `PublicItemService` | `CreateItem`           | `CreateItemRequest` → `CreateItemResponse`                     | The owner tab, or a joined member tab                |
| `PublicItemService` | `GetUploadUrls`        | `UploadUrlsRequest` → `UploadUrlsResponse`                     | The uploader, while uploading                        |
| `PublicItemService` | `UpdateUploadProgress` | `UpdateUploadProgressRequest` → `UpdateUploadProgressResponse` | The uploader, while uploading                        |
| `PublicItemService` | `CompleteItem`         | `CompleteItemRequest` → `Item`                                 | The uploader, while uploading                        |
| `PublicItemService` | `CancelItem`           | `CancelItemRequest` → `Item`                                   | The uploader, while uploading                        |
| `PublicItemService` | `DeleteItem`           | `DeleteItemRequest` → `Item`                                   | The uploader, or the owner tab, for a ready item     |
| `PublicItemService` | `AddItemKeys`          | `AddItemKeysRequest` → `AddItemKeysResponse`                   | The owner tab, for its own items and a joined member |
| `PublicItemService` | `GetDownloadUrl`       | `DownloadUrlRequest` → `DownloadUrl`                           | A tab holding a key, for a ready item                |
| `PublicItemService` | `EndDownload`          | `EndDownloadRequest` → `EndDownloadResponse`                   | A tab holding a key, for a ready item                |

- Every request carries the caller's `stream_id`. `CreateItemRequest` and `AddItemKeysRequest` carry the
  `clipboard_id`; the others carry an `item_id`.
- `CreateItemRequest`: `kind`, `size`, `encrypted_header`, `wrap_algorithm` and `repeated Key
keys`, each an `optional string member_id` (absent: the owner) and a `wrapped_key`.
- `CreateItemResponse`: the `Item`, `part_size`, `part_count` and the first `repeated UploadUrl upload_urls`.
  `UploadUrl` is a `part` number, a `url` and `expires_at`. `UploadUrlsRequest` asks for `first_part` and
  `count` (at most 100).
- `AddItemKeysRequest`: a `member_id` and `repeated Key keys`, each an `item_id` and a `wrapped_key`.
- `EndDownloadRequest`: an `item_id` and `completed` (false: the download failed or was cancelled).
- `Item`: `id`, `clipboard_id`, `optional string member_id` (absent: the owner added it), `Kind kind` (file, text,
  image, secret), `size`, `encrypted_header`, `State state` (uploading, ready, cancelled, failed,
  deleted), `uploaded_size`, `optional bytes wrapped_key` (this tab's own), `wrap_algorithm`, `repeated Reader
readers` (the uploader's view only: `member_id`, `downloaded_at`, `downloading_since`), `created_at`, `ready_at`
  and `ended_at` (unset until cancelled, failed or deleted). `WrapAlgorithm` is a top-level enum (X25519 and AES-256-GCM).
- `ItemRecord` (Redis, never returned): the `Item` fields without the per-tab ones, plus `repeated Reader readers`
  (each reader's `optional member_id`, `wrapped_key`, `downloaded_at`, `downloading_since`), the `stream_id` of the
  tab that started the upload, `optional user_id` and `public_ip`, `storage_key`, `upload_id`, `part_size`, `part_count` and
  `blob_expires_at`.
- `stream.v1.Event` gains `Item item`: one item's full state, at most once per item per second. On connect, each
  clipboard event is followed by that clipboard's items.
