import { create } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { UPLOAD_URLS_PER_CALL_MAX } from '@clipboard/config';
import {
  AccessError_Reason,
  type AddItemKeysRequest,
  type AddItemKeysResponse,
  AddItemKeysResponseSchema,
  type CancelItemRequest,
  type CompleteItemRequest,
  type CreateItemRequest,
  type CreateItemResponse,
  CreateItemResponseSchema,
  type DeleteItemRequest,
  type DownloadUrl,
  type DownloadUrlRequest,
  DownloadUrlSchema,
  type EndDownloadRequest,
  type EndDownloadResponse,
  EndDownloadResponseSchema,
  type Item,
  Item_State,
  type ItemRecord,
  type ItemRecord_Reader,
  ItemRecord_ReaderSchema,
  ItemRecordSchema,
  Member_Status,
  type PublicItemService,
  type UpdateUploadProgressRequest,
  type UpdateUploadProgressResponse,
  UpdateUploadProgressResponseSchema,
  type UploadUrl,
  UploadUrlSchema,
  type UploadUrlsRequest,
  type UploadUrlsResponse,
  UploadUrlsResponseSchema,
} from '@clipboard/proto-gen';
import { nextIdleExpiryMs } from '@clipboard/protocol';
import type {
  ConnectError,
  HandlerContext,
  ServiceImpl,
} from '@connectrpc/connect';
import type { PublicCaller } from '../../auth/caller';
import { PublicHandler } from '../../auth/handlers';
import { accessError, invalidArgument, rateLimited } from '../../errors';
import type { StoredClipboard } from '../../stores/clipboards';
import { blobKey, partCountOf } from '../../stores/storage';
import {
  assertOpen,
  type ClipboardDeps,
  ClipboardDomain,
  maxExpiryOf,
} from '../clipboard/domain';
import { closed, notOwner, unknownMember } from '../clipboard/errors';
import { isId, isOpen, newId, touch } from '../clipboard/rules';
import {
  itemLimit,
  noKey,
  notDeleter,
  notInClipboard,
  notOwnersItem,
  notUploader,
  notUploading,
  ownerGone,
  stillUploading,
  unknownItem,
} from './errors';
import { joinParts } from './joinParts';
import type { ItemLife } from './life';
import {
  checkCreate,
  checkWrappedKey,
  isUploader,
  joinedIds,
  readerOf,
  type Role,
  roleOf,
  stillIn,
  uploadOf,
} from './rules';
import { endedView, itemView } from './views';

/*
 * PublicItemService (docs/items.md): adding an item and uploading its parts
 * to signed URLs, completing, cancelling and deleting it, the owner wrapping
 * keys for members who joined later, download URLs, and readers saying how
 * their downloads ended. The bytes never come here. Every call names the caller's own stream, which says who it is in the
 * clipboard: the owner tab, or the tab of a joined member.
 */

/** What a call on an item works with, once the clipboard is open and the caller is in it. */
interface At {
  readonly caller: PublicCaller;
  readonly clipboard: StoredClipboard;
  readonly record: ItemRecord;
  readonly role: Role;
}

export class Public_Item
  extends PublicHandler
  implements ServiceImpl<typeof PublicItemService>
{
  private readonly domain: ClipboardDomain;
  private readonly life: ItemLife;

  constructor(private readonly deps: ClipboardDeps) {
    super();
    this.domain = new ClipboardDomain(deps);
    this.life = this.domain.itemLife;
  }

  async createItem(
    request: CreateItemRequest,
    ctx: HandlerContext,
  ): Promise<CreateItemResponse> {
    const caller = this.caller(ctx);
    const { config, items, uploads, blobs, storage } = this.deps;
    const stream = await this.domain.stream(caller, request.streamId);
    const found = await this.domain.load(request.clipboardId);
    assertOpen(found);
    const role = roleOf(found, stream);
    if (role === undefined) {
      throw notInClipboard();
    }
    if (caller.user === undefined && config.anonymousCreateDisabled) {
      throw accessError(AccessError_Reason.LOGIN_REQUIRED);
    }
    checkCreate(found, role, request, {
      headerMaxSize: config.items.headerMaxSize,
      maxItemSize: config.tiers[caller.tier].maxItemSize,
    });
    // A first look, so a call over a limit starts no upload and uses up no
    // bytes; ItemStore.create decides.
    const max = {
      live: config.items.maxItems,
      ever: config.items.maxUploadedItems,
    };
    const counts = await items.counts(found.record.id, role.memberId);
    if (counts.live >= max.live || counts.ever >= max.ever) {
      throw itemLimit();
    }
    const size = Number(request.size);
    await this.countUpload(caller, size);

    const now = Date.now();
    const id = newId();
    const blobExpiresAt =
      now + config.clipboards.maxLifetime + config.items.storageGrace;
    let record = create(ItemRecordSchema, {
      id,
      clipboardId: found.record.id,
      ...(role.memberId === undefined ? {} : { memberId: role.memberId }),
      kind: request.kind,
      size: request.size,
      encryptedHeader: request.encryptedHeader,
      state: Item_State.UPLOADING,
      wrapAlgorithm: request.wrapAlgorithm,
      readers: request.keys.map((k) => ({
        ...(k.memberId === undefined ? {} : { memberId: k.memberId }),
        wrappedKey: k.wrappedKey,
      })),
      createdAt: timestampFromMs(now),
      streamId: stream.streamId,
      ...(caller.user === undefined ? {} : { userId: caller.user.id }),
      publicIp: caller.clientIp,
      storageKey: blobKey(found.record.id, id),
      partSize: BigInt(config.items.partSize),
      partCount: partCountOf(size, config.items.partSize),
      blobExpiresAt: timestampFromMs(blobExpiresAt),
      updatedAt: timestampFromMs(now),
    });
    // Each step comes before the one that needs it undone: the blob has a
    // deadline before there is one, and the item a record before the
    // clipboard is checked again, so a close or a leave from then on sees it.
    let clipboard: StoredClipboard;
    let uploadUrls: UploadUrl[];
    try {
      await blobs.set([record.storageKey], blobExpiresAt);
      record.uploadId = await storage.startUpload(record.storageKey, {
        size,
        partSize: config.items.partSize,
        expiresAt: blobExpiresAt,
      });
      uploadUrls = await this.signParts(record, 1, UPLOAD_URLS_PER_CALL_MAX);
      await uploads.add({ clipboardId: found.record.id, itemId: id }, now);
      const keepUntil = maxExpiryOf(found) + this.domain.presenceTtl;
      if (!(await items.create(record, max, keepUntil))) {
        throw itemLimit();
      }
      ({ clipboard } = await this.domain.change(found.record.id, (c, at) => {
        assertOpen(c);
        if (!stillIn(c, role)) {
          throw notInClipboard();
        }
        if (role.memberId !== undefined && c.record.ownerLeftAt !== undefined) {
          throw ownerGone();
        }
        // Adding an item is activity.
        touch(c, at, config.clipboards.idleTtl);
      }));
    } catch (err) {
      await this.life.undo(found, record);
      throw err;
    }
    // Members who left since the caller wrapped the keys get none.
    const joined = joinedIds(clipboard);
    const gone = new Set(
      record.readers.flatMap((r) =>
        r.memberId === undefined || joined.has(r.memberId) ? [] : [r.memberId],
      ),
    );
    const kept = await this.life.dropKeys(clipboard, record, gone);
    if (kept === undefined) {
      throw await this.ended(found.record.id);
    }
    record = kept;
    await this.life.publish(clipboard, record);
    return create(CreateItemResponseSchema, {
      item: itemView(record, role)!,
      partSize: record.partSize,
      partCount: record.partCount,
      uploadUrls,
    });
  }

  async getUploadUrls(
    request: UploadUrlsRequest,
    ctx: HandlerContext,
  ): Promise<UploadUrlsResponse> {
    const { record } = await this.uploaderAt(request, ctx);
    if (record.state !== Item_State.UPLOADING) {
      throw notUploading();
    }
    if (request.firstPart < 1 || request.firstPart > record.partCount) {
      throw invalidArgument('No such part.');
    }
    if (request.count < 1 || request.count > UPLOAD_URLS_PER_CALL_MAX) {
      throw invalidArgument(
        `Ask for 1 to ${UPLOAD_URLS_PER_CALL_MAX} parts at once.`,
      );
    }
    return create(UploadUrlsResponseSchema, {
      uploadUrls: await this.signParts(
        record,
        request.firstPart,
        request.count,
      ),
    });
  }

  async updateUploadProgress(
    request: UpdateUploadProgressRequest,
    ctx: HandlerContext,
  ): Promise<UpdateUploadProgressResponse> {
    const { clipboard, record } = await this.uploaderAt(request, ctx);
    if (request.uploadedSize > record.size) {
      throw invalidArgument("That's more than the item's size.");
    }
    const done = await this.deps.items.update(
      clipboard.record.id,
      record.id,
      (r) => {
        if (r.state !== Item_State.UPLOADING) {
          throw notUploading();
        }
        r.uploadedSize = request.uploadedSize;
      },
    );
    if (done === undefined) {
      throw await this.ended(clipboard.record.id);
    }
    await this.keepOpen(clipboard);
    await this.life.publish(clipboard, done.record);
    return create(UpdateUploadProgressResponseSchema);
  }

  async completeItem(
    request: CompleteItemRequest,
    ctx: HandlerContext,
  ): Promise<Item> {
    const { clipboard, role } = await this.uploaderAt(request, ctx);
    const record = await joinParts(
      this.deps,
      this.life,
      clipboard,
      request.itemId,
      ctx.signal,
    );
    if (record === undefined) {
      throw await this.ended(clipboard.record.id);
    }
    // Who's in the clipboard may have changed while storage joined the parts.
    const now = await this.domain.load(clipboard.record.id);
    await this.life.publish(now, record);
    return itemView(record, role)!;
  }

  async cancelItem(
    request: CancelItemRequest,
    ctx: HandlerContext,
  ): Promise<Item> {
    const { clipboard, record } = await this.uploaderAt(request, ctx);
    const done = await this.life.end(clipboard, record, Item_State.CANCELLED);
    if (done !== undefined) {
      return endedView(done);
    }
    const { items } = this.deps;
    if ((await items.get(clipboard.record.id, record.id)) !== undefined) {
      throw notUploading();
    }
    throw await this.ended(clipboard.record.id);
  }

  async deleteItem(
    request: DeleteItemRequest,
    ctx: HandlerContext,
  ): Promise<Item> {
    const { clipboard, record, role } = await this.at(request, ctx);
    if (role.memberId !== undefined && !isUploader(record, role)) {
      throw notDeleter();
    }
    if (record.state === Item_State.UPLOADING) {
      throw stillUploading();
    }
    const done = await this.life.end(clipboard, record, Item_State.DELETED);
    if (done === undefined) {
      throw await this.ended(clipboard.record.id);
    }
    return endedView(done);
  }

  async addItemKeys(
    request: AddItemKeysRequest,
    ctx: HandlerContext,
  ): Promise<AddItemKeysResponse> {
    const caller = this.caller(ctx);
    const { config, items } = this.deps;
    const stream = await this.domain.stream(caller, request.streamId);
    const clipboard = await this.domain.load(request.clipboardId);
    assertOpen(clipboard);
    const role = roleOf(clipboard, stream);
    if (role === undefined || role.memberId !== undefined) {
      throw notOwner();
    }
    const { memberId, keys } = request;
    const member = clipboard.members.find((m) => m.id === memberId);
    if (member === undefined) {
      throw unknownMember();
    }
    if (member.status !== Member_Status.JOINED) {
      throw invalidArgument('Only a joined member gets keys.');
    }
    const wrapped = new Map(keys.map((k) => [k.itemId, k.wrappedKey]));
    if (keys.length > config.items.maxItems || wrapped.size < keys.length) {
      throw invalidArgument(
        `At most ${config.items.maxItems} keys, one for each item.`,
      );
    }
    keys.forEach((k) => checkWrappedKey(k.wrappedKey));
    const id = clipboard.record.id;
    const found = await items.getMany(id, [...wrapped.keys()]);
    for (const itemId of wrapped.keys()) {
      const record = found.get(itemId);
      if (record === undefined) {
        throw unknownItem();
      }
      if (record.memberId !== undefined) {
        throw notOwnersItem();
      }
    }

    // One that ends in between is skipped.
    const written = await Promise.all(
      [...wrapped].map(([itemId, wrappedKey]) =>
        items.update(id, itemId, (r) => {
          const reader = r.readers.find((x) => x.memberId === memberId);
          if (reader !== undefined) {
            reader.wrappedKey = wrappedKey;
          } else {
            r.readers.push(
              create(ItemRecord_ReaderSchema, { memberId, wrappedKey }),
            );
          }
        }),
      ),
    );
    const records = written.flatMap((w) => (w === undefined ? [] : [w.record]));
    // A member that left meanwhile may have gone before its keys came.
    const now = await this.domain.load(id);
    if (!joinedIds(now).has(memberId)) {
      const gone = new Set([memberId]);
      await Promise.all(records.map((r) => this.life.dropKeys(now, r, gone)));
      return create(AddItemKeysResponseSchema);
    }
    await Promise.all(records.map((r) => this.life.publish(now, r)));
    return create(AddItemKeysResponseSchema);
  }

  async getDownloadUrl(
    request: DownloadUrlRequest,
    ctx: HandlerContext,
  ): Promise<DownloadUrl> {
    const at = await this.readerAt(request, ctx);
    const { caller, record } = at;
    await this.countDownload(caller, Number(record.size));
    const { config, storage } = this.deps;
    const expiresAt = Date.now() + config.items.downloadUrlTtl;
    const url = await storage.signDownload(record.storageKey, expiresAt);
    await this.updateReader(at, (reader, now) => {
      const first =
        reader.downloadedAt === undefined &&
        reader.downloadingSince === undefined;
      if (first) {
        reader.downloadingSince = timestampFromMs(now);
      }
      return first;
    });
    return create(DownloadUrlSchema, {
      url,
      expiresAt: timestampFromMs(expiresAt),
    });
  }

  async endDownload(
    request: EndDownloadRequest,
    ctx: HandlerContext,
  ): Promise<EndDownloadResponse> {
    const at = await this.readerAt(request, ctx);
    await this.updateReader(at, (reader, now) => {
      const running = reader.downloadingSince !== undefined;
      const first = request.completed && reader.downloadedAt === undefined;
      reader.downloadingSince = undefined;
      if (first) {
        reader.downloadedAt = timestampFromMs(now);
      }
      return running || first;
    });
    return create(EndDownloadResponseSchema);
  }

  // ── Shared ─────────────────────────────────────────────────────────────

  /**
   * The item a call names, with its clipboard open and the caller in it. An
   * item of a clipboard that closed is REASON_CLOSED, though it went with it.
   */
  private async at(
    request: { readonly itemId: string; readonly streamId: string },
    ctx: HandlerContext,
  ): Promise<At> {
    const caller = this.caller(ctx);
    const { items } = this.deps;
    const { itemId } = request;
    const stream = await this.domain.stream(caller, request.streamId);
    const clipboardId = isId(itemId)
      ? await items.clipboardOf(itemId)
      : undefined;
    if (clipboardId === undefined) {
      throw unknownItem();
    }
    const [clipboard, record] = await Promise.all([
      this.domain.load(clipboardId),
      items.get(clipboardId, itemId),
    ]);
    assertOpen(clipboard);
    // Before the item: a tab that isn't in the clipboard doesn't learn whether
    // the item is still there.
    const role = roleOf(clipboard, stream);
    if (role === undefined) {
      throw notInClipboard();
    }
    if (record === undefined) {
      throw unknownItem();
    }
    return { caller, clipboard, record, role };
  }

  /** The same, for the item's uploader only. */
  private async uploaderAt(
    request: { readonly itemId: string; readonly streamId: string },
    ctx: HandlerContext,
  ): Promise<At> {
    const at = await this.at(request, ctx);
    if (!isUploader(at.record, at.role)) {
      throw notUploader();
    }
    return at;
  }

  /** The same, for a tab that may read the item now: it holds a key, and the item is ready. */
  private async readerAt(
    request: { readonly itemId: string; readonly streamId: string },
    ctx: HandlerContext,
  ): Promise<At> {
    const at = await this.at(request, ctx);
    if (readerOf(at.record, at.role) === undefined) {
      throw noKey();
    }
    if (at.record.state !== Item_State.READY) {
      throw stillUploading();
    }
    return at;
  }

  /**
   * Changes how far the caller's download of the item is. `change` says
   * whether it did: only then does the uploader, the one who sees it, hear.
   */
  private async updateReader(
    { clipboard, record, role }: At,
    change: (reader: ItemRecord_Reader, now: number) => boolean,
  ): Promise<void> {
    const done = await this.deps.items.update(
      clipboard.record.id,
      record.id,
      (r, now) => {
        const reader = readerOf(r, role);
        if (reader === undefined) {
          throw noKey();
        }
        return change(reader, now);
      },
    );
    if (done === undefined) {
      throw await this.ended(clipboard.record.id);
    }
    if (done.result) {
      await this.life.publish(clipboard, done.record, 'uploader');
    }
  }

  /** Why an item that was there isn't any more: its clipboard closed, or it ended. */
  private async ended(clipboardId: string): Promise<ConnectError> {
    const c = await this.deps.clipboards.get(clipboardId);
    return c !== undefined && !isOpen(c) ? closed() : unknownItem();
  }

  /** Signed URLs for `count` parts from `first`, as far as the item has them. */
  private async signParts(
    record: ItemRecord,
    first: number,
    count: number,
  ): Promise<UploadUrl[]> {
    const { config, storage } = this.deps;
    const expiresAt = Date.now() + config.items.uploadUrlTtl;
    const upload = uploadOf(record);
    const length = Math.min(count, record.partCount - first + 1);
    return Promise.all(
      Array.from({ length }, async (_, i) =>
        create(UploadUrlSchema, {
          part: first + i,
          url: await storage.signPart(upload, first + i, expiresAt),
          expiresAt: timestampFromMs(expiresAt),
        }),
      ),
    );
  }

  /** The declared size counts, per user signed in and per public IP anonymous, and is never given back. */
  private async countUpload(caller: PublicCaller, size: number): Promise<void> {
    const { rateLimiter } = this.deps;
    const allowed =
      caller.user === undefined
        ? await rateLimiter.consume('uploadBytesPerIp', caller.ipGroup, size)
        : await rateLimiter.consume('uploadBytesPerUser', caller.user.id, size);
    if (!allowed) {
      throw rateLimited();
    }
  }

  /** Every download counts per public IP; an anonymous one its bytes too. */
  private async countDownload(
    caller: PublicCaller,
    size: number,
  ): Promise<void> {
    const { rateLimiter } = this.deps;
    const allowed =
      (await rateLimiter.consume('downloadsPerIp', caller.ipGroup)) &&
      (caller.user !== undefined ||
        (await rateLimiter.consume(
          'downloadBytesPerIp',
          caller.ipGroup,
          size,
        )));
    if (!allowed) {
      throw rateLimited();
    }
  }

  /**
   * Progress is activity: the idle close moves. Streams merge changes over
   * STREAM_EVENT_INTERVAL, so a smaller move isn't worth writing the
   * clipboard for; many uploads at once would each write it every second.
   */
  private async keepOpen(c: StoredClipboard): Promise<void> {
    const { clipboards, streams } = this.deps.config;
    const { idleExpiresAt } = c.record;
    const next = nextIdleExpiryMs(
      Date.now(),
      clipboards.idleTtl,
      maxExpiryOf(c),
    );
    const worth = Math.min(streams.eventInterval, clipboards.idleTtl / 2);
    if (
      idleExpiresAt !== undefined &&
      next - timestampMs(idleExpiresAt) < worth
    ) {
      return;
    }
    await this.domain.change(c.record.id, (x, now) => {
      assertOpen(x);
      touch(x, now, clipboards.idleTtl);
    });
  }
}
