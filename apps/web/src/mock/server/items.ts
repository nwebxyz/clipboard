import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, type ServiceImpl } from '@connectrpc/connect';
import {
  CLIPBOARD_MAX_ITEMS,
  ITEM_DOWNLOAD_URL_TTL,
  ITEM_MAX_PARTS,
  UPLOAD_URLS_PER_CALL_MAX,
  WRAPPED_KEY_MAX_SIZE,
} from '@clipboard/config';
import {
  Item_State,
  ItemError_Reason,
  ItemRecord_ReaderSchema,
  ItemRecordSchema,
  Member_Status,
  type PublicItemService,
} from '@clipboard/proto-gen';
import { callerOf } from './callers';
import {
  endItem,
  isOwnerTab,
  itemViewFor,
  joinedEntryOf,
  publishItem,
} from './itemLife';
import {
  assertUploading,
  checkCreate,
  denied,
  ended,
  invalid,
  itemAt,
  itemError,
  itemOf,
  outOfTurn,
  partBytes,
  readerOfReady,
  uploaderAt,
  uploadUrls,
} from './itemRules';
import {
  assertOpen,
  callerStream,
  entryOf,
  ownedByCaller,
  publishClipboard,
  touchClipboard,
} from './lifecycle';
import { memberIn } from './members';
import { newId, now, nowMs, type ServerState, uploaderKey } from './state';

/*
 * PublicItemService (docs/items.md): adding an item and uploading its parts
 * to signed URLs, completing, cancelling and deleting it, the owner wrapping
 * keys for members who joined later, download URLs, and readers saying how
 * their downloads ended. The bytes never come here: they go to the mock
 * storage (../storage.ts). The rules are in itemRules.ts.
 */

export function itemService(
  state: ServerState,
): Partial<ServiceImpl<typeof PublicItemService>> {
  return {
    async createItem(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const stream = callerStream(state, caller, req.streamId);
      const entry = entryOf(state, req.clipboardId);
      assertOpen(entry);
      const owner = isOwnerTab(entry, stream);
      const member = owner ? undefined : joinedEntryOf(entry, stream);
      if (!owner && member === undefined) {
        throw denied('Not the owner tab or a joined member.');
      }
      checkCreate(state, caller, entry, member, req);
      const size = Number(req.size);

      const at = now(state);
      // Mock only: small parts, so progress bars move, but never more than
      // ITEM_MAX_PARTS: a larger item gets parts just large enough.
      const partSize = Math.max(
        state.opts.partSize,
        Math.ceil(size / ITEM_MAX_PARTS),
      );
      const id = newId();
      const rec = create(ItemRecordSchema, {
        id,
        clipboardId: entry.record.id,
        memberId: member?.id,
        kind: req.kind,
        size: req.size,
        encryptedHeader: new Uint8Array(req.encryptedHeader),
        state: Item_State.UPLOADING,
        wrapAlgorithm: req.wrapAlgorithm,
        readers: req.keys.map((k) => ({
          memberId: k.memberId,
          wrappedKey: new Uint8Array(k.wrappedKey),
        })),
        createdAt: at,
        streamId: stream.id,
        userId: caller.user?.id,
        publicIp: caller.ip,
        storageKey: `clipboards/${entry.record.id}/${id}`,
        uploadId: newId(),
        partSize: BigInt(partSize),
        partCount: Math.ceil(size / partSize),
        blobExpiresAt: timestampFromMs(nowMs(state) + state.opts.lifetimeMs),
        updatedAt: at,
      });
      state.items.set(id, rec);
      state.itemClipboards.set(id, rec.clipboardId);
      const key = uploaderKey(entry.record.id, member?.id);
      state.uploaded.set(key, (state.uploaded.get(key) ?? 0) + 1);
      // Adding an item is activity.
      touchClipboard(state, entry);
      publishClipboard(state, entry);
      publishItem(state, entry, rec);
      return {
        item: itemViewFor(entry, rec, stream),
        partSize: rec.partSize,
        partCount: rec.partCount,
        uploadUrls: uploadUrls(state, rec, 1, UPLOAD_URLS_PER_CALL_MAX),
      };
    },

    async getUploadUrls(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { rec } = uploaderAt(state, caller, req.itemId, req.streamId);
      assertUploading(rec);
      if (req.firstPart < 1 || req.firstPart > rec.partCount) {
        throw invalid('No such part.');
      }
      if (req.count < 1 || req.count > UPLOAD_URLS_PER_CALL_MAX) {
        throw invalid('Too many parts.');
      }
      return { uploadUrls: uploadUrls(state, rec, req.firstPart, req.count) };
    },

    async updateUploadProgress(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, rec } = uploaderAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      assertUploading(rec);
      if (req.uploadedSize > rec.size) {
        throw invalid('More than the size.');
      }
      rec.uploadedSize = req.uploadedSize;
      rec.updatedAt = now(state);
      // An upload in progress counts as activity.
      touchClipboard(state, entry);
      publishClipboard(state, entry);
      publishItem(state, entry, rec);
      return {};
    },

    async completeItem(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, stream, rec } = uploaderAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      if (rec.state === Item_State.UPLOADING) {
        const stored = state.storage.storedParts(rec.id);
        let total = 0;
        for (const n of stored.values()) {
          total += n;
        }
        if (total > Number(rec.size)) {
          endItem(state, entry, rec, Item_State.FAILED);
          throw outOfTurn('The parts add up to more than the size.');
        }
        const missing: number[] = [];
        for (let part = 1; part <= rec.partCount; part++) {
          if (stored.get(part) !== partBytes(rec, part)) {
            missing.push(part);
          }
        }
        if (missing.length > 0) {
          throw itemError(
            Code.FailedPrecondition,
            ItemError_Reason.UPLOAD_INCOMPLETE,
            'A part is missing.',
            missing,
          );
        }
        state.storage.join(rec.id, rec.partCount);
        rec.state = Item_State.READY;
        rec.uploadedSize = rec.size;
        rec.readyAt = now(state);
        rec.updatedAt = rec.readyAt;
        rec.uploadId = '';
        publishItem(state, entry, rec);
      }
      const view = itemViewFor(entry, rec, stream);
      if (view === undefined) {
        throw denied('Not the uploader.');
      }
      return view;
    },

    async cancelItem(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, stream, rec } = uploaderAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      if (rec.state === Item_State.READY) {
        throw outOfTurn('Delete it instead.');
      }
      const view = itemViewFor(entry, rec, stream);
      endItem(state, entry, rec, Item_State.CANCELLED);
      return ended(view, rec);
    },

    async deleteItem(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, stream, rec } = itemAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      const owner = isOwnerTab(entry, stream);
      // Its uploader while still in the clipboard: a member who left or was
      // removed sees none of its items any more.
      const uploader =
        rec.streamId === stream.id &&
        (rec.memberId === undefined
          ? owner
          : joinedEntryOf(entry, stream)?.id === rec.memberId);
      if (!uploader && !owner) {
        throw denied('Only the uploader or the owner deletes.');
      }
      if (rec.state === Item_State.UPLOADING) {
        throw outOfTurn('Still uploading: cancel it instead.');
      }
      const view = itemViewFor(entry, rec, stream);
      endItem(state, entry, rec, Item_State.DELETED);
      return ended(view, rec);
    },

    async addItemKeys(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const entry = ownedByCaller(state, caller, req.clipboardId, req.streamId);
      const m = memberIn(entry, req.memberId);
      if (m.status !== Member_Status.JOINED) {
        throw invalid('Not a joined member.');
      }
      if (req.keys.length > CLIPBOARD_MAX_ITEMS) {
        throw invalid('Too many keys.');
      }
      const recs = req.keys.map((k) => {
        const rec = itemOf(state, k.itemId);
        if (rec.clipboardId !== entry.record.id || rec.memberId !== undefined) {
          throw denied("Not one of the owner's items.");
        }
        if (k.wrappedKey.length > WRAPPED_KEY_MAX_SIZE) {
          throw invalid('A wrapped key is too long.');
        }
        return rec;
      });
      req.keys.forEach((k, i) => {
        const rec = recs[i]!;
        // A key already there is replaced.
        rec.readers = [
          ...rec.readers.filter((r) => r.memberId !== m.id),
          create(ItemRecord_ReaderSchema, {
            memberId: m.id,
            wrappedKey: new Uint8Array(k.wrappedKey),
          }),
        ];
        rec.updatedAt = now(state);
        publishItem(state, entry, rec);
      });
      return {};
    },

    async getDownloadUrl(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, stream, rec } = itemAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      const reader = readerOfReady(entry, stream, rec);
      if (
        reader.downloadedAt === undefined &&
        reader.downloadingSince === undefined
      ) {
        reader.downloadingSince = now(state);
        publishItem(state, entry, rec);
      }
      const expiresAtMs = nowMs(state) + ITEM_DOWNLOAD_URL_TTL;
      return {
        url: state.storage.signDownload(rec.id, expiresAtMs),
        expiresAt: timestampFromMs(expiresAtMs),
      };
    },

    async endDownload(req, ctx) {
      const caller = await callerOf(state, ctx.requestHeader);
      const { entry, stream, rec } = itemAt(
        state,
        caller,
        req.itemId,
        req.streamId,
      );
      const reader = readerOfReady(entry, stream, rec);
      const running = reader.downloadingSince !== undefined;
      const first = req.completed && reader.downloadedAt === undefined;
      reader.downloadingSince = undefined;
      if (first) {
        reader.downloadedAt = now(state);
      }
      if (running || first) {
        publishItem(state, entry, rec);
      }
      return {};
    },
  };
}
