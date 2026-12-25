import type { ServerConfig } from '@clipboard/config/server';
import { Item_State, type ItemRecord } from '@clipboard/proto-gen';
import { errorName, log } from '../../log';
import { againEntry, type BlobExpiryStore } from '../../stores/blobExpiry';
import type { StoredClipboard } from '../../stores/clipboards';
import { type EventBus, itemMessage, topics } from '../../stores/events';
import type { ItemStore } from '../../stores/items';
import type { OpenUploadStore } from '../../stores/openUploads';
import { type BlobStorage, blobPrefix } from '../../stores/storage';
import { settleAll } from '../settle';
import { joinedIds } from './rules';

/*
 * How items end (docs/items.md, "An item" and "Deleting blobs on time"), and
 * who hears when one changes: shared by the item handlers, by what follows
 * from a clipboard change, and by the sweeps.
 *
 * A blob is made due in the blob expiry index before anything else is done
 * about it, and leaves the index only once storage confirmed the delete. So
 * the delete itself runs in the background: nobody waits for storage, and the
 * blob sweep finishes what storage or this instance didn't. A blob that was
 * uploading is made due a second time, when its last upload URL has expired: a
 * part, or a join, that was on its way may still land until then.
 */

/** What items are built on: config and store interfaces only. */
export interface ItemDeps {
  readonly config: ServerConfig;
  readonly events: EventBus;
  readonly items: ItemStore;
  readonly uploads: OpenUploadStore;
  readonly blobs: BlobExpiryStore;
  readonly storage: BlobStorage;
}

/** CANCELLED and FAILED end an upload, DELETED a ready item. */
export type FinalState =
  Item_State.CANCELLED | Item_State.FAILED | Item_State.DELETED;

export class ItemLife {
  constructor(private readonly deps: ItemDeps) {}

  /**
   * Tells the devices that may see the item that it changed: the owner's, its
   * uploader's and each key holder's, or its uploader's alone for what only
   * the uploader sees. The change is written already, so one that can't be
   * told is only logged.
   */
  async publish(
    c: StoredClipboard,
    record: ItemRecord,
    to: 'everyone' | 'uploader' = 'everyone',
  ): Promise<void> {
    // As in ItemRecord.member_id: no ID is the owner.
    const ids = new Set([record.memberId]);
    if (to === 'everyone') {
      ids.add(undefined);
      record.readers.forEach((r) => ids.add(r.memberId));
    }
    const devices = new Set<string>();
    if (ids.has(undefined) && c.record.owner !== undefined) {
      devices.add(c.record.owner.deviceId);
    }
    for (const m of c.members.filter((x) => ids.has(x.id))) {
      devices.add(m.deviceId);
    }
    const message = itemMessage(c.record.id, record.id);
    await settleAll(
      'items',
      [...devices].map((d) => [
        'publish',
        this.deps.events.publish(topics.clipboardDevice(d), message),
      ]),
    );
  }

  /**
   * Ends an item: its record is replaced by its final state, its blob goes
   * and every tab that saw it hears. Undefined, and nothing done, when it
   * isn't in the state that can end this way.
   */
  async end(
    c: StoredClipboard,
    record: ItemRecord,
    to: FinalState,
  ): Promise<ItemRecord | undefined> {
    const uploading = to !== Item_State.DELETED;
    const done = await this.deps.items.end(
      c.record.id,
      record.id,
      uploading ? Item_State.UPLOADING : Item_State.READY,
      to,
    );
    if (done === undefined) {
      return undefined;
    }
    await settleAll('items', [
      ['publish', this.publish(c, done.before)],
      ['discard blob', this.discard(record, uploading)],
      ...(uploading ? [this.leaveUploads(record)] : []),
    ]);
    return done.ended;
  }

  /** Takes back an item whose CreateItem failed, however far it got. */
  async undo(c: StoredClipboard, record: ItemRecord): Promise<void> {
    try {
      if ((await this.end(c, record, Item_State.FAILED)) !== undefined) {
        return;
      }
    } catch (err) {
      log.error('items: undo failed', { error: errorName(err) });
    }
    await settleAll('items', [
      ['discard blob', this.discard(record, true)],
      this.leaveUploads(record),
    ]);
  }

  /** Deletes an item's blob. `uploading`: an upload URL for it may still be valid. */
  async discard(record: ItemRecord, uploading: boolean): Promise<void> {
    const { blobs, storage } = this.deps;
    const now = Date.now();
    const key = record.storageKey;
    await this.makeDue([key], uploading ? [key] : [], now);
    this.inBackground(async () => {
      await storage.remove(key);
      await blobs.remove([key], now);
    });
  }

  /**
   * A clipboard closed: all its items and blobs go, with no item events (the
   * closed clipboard tells every tab). Safe to repeat.
   */
  async closed(clipboardId: string): Promise<void> {
    const { blobs, items, storage } = this.deps;
    const records = await items.list(clipboardId);
    const uploading = records.filter((r) => r.state === Item_State.UPLOADING);
    const keys = records.map((r) => r.storageKey);
    const now = Date.now();
    await this.makeDue(
      keys,
      uploading.map((r) => r.storageKey),
      now,
    );
    await settleAll(
      'items',
      uploading.map((r) => this.leaveUploads(r)),
    );
    await items.drop(clipboardId);
    this.inBackground(async () => {
      await storage.removePrefix(blobPrefix(clipboardId));
      await blobs.remove(keys, now);
    });
  }

  /**
   * What a change to an open clipboard means for its items:
   * - the owner is gone: every upload fails, and members' ready items are
   *   deleted, since only the owner could read them;
   * - a member left or was removed: its uploads fail and its wrapped keys go.
   */
  async settle(before: StoredClipboard, after: StoredClipboard): Promise<void> {
    const ownerLeft =
      before.record.ownerLeftAt === undefined &&
      after.record.ownerLeftAt !== undefined;
    const still = joinedIds(after);
    const left = new Set([...joinedIds(before)].filter((id) => !still.has(id)));
    if (!ownerLeft && left.size === 0) {
      return;
    }
    const records = await this.deps.items.list(after.record.id);
    await settleAll(
      'items',
      records.map((r) => [
        'follow clipboard',
        this.follow(after, r, ownerLeft, left),
      ]),
    );
  }

  private async follow(
    c: StoredClipboard,
    record: ItemRecord,
    ownerLeft: boolean,
    left: ReadonlySet<string>,
  ): Promise<void> {
    const { memberId } = record;
    const uploaderLeft = memberId !== undefined && left.has(memberId);
    const uploading = record.state === Item_State.UPLOADING;
    if (
      uploading &&
      (ownerLeft || uploaderLeft) &&
      (await this.end(c, record, Item_State.FAILED)) !== undefined
    ) {
      return;
    }
    // Here too when the upload got ready just before it could fail.
    if (ownerLeft && memberId !== undefined) {
      await this.end(c, record, Item_State.DELETED);
      return;
    }
    if (memberId === undefined) {
      await this.dropKeys(c, record, left);
    }
  }

  /** Deletes the wrapped keys of members who are gone. Only the owner sees that. */
  async dropKeys(
    c: StoredClipboard,
    record: ItemRecord,
    gone: ReadonlySet<string>,
  ): Promise<ItemRecord | undefined> {
    const isGone = (id: string | undefined) => id !== undefined && gone.has(id);
    if (!record.readers.some((r) => isGone(r.memberId))) {
      return record;
    }
    const done = await this.deps.items.update(c.record.id, record.id, (r) => {
      r.readers = r.readers.filter((x) => !isGone(x.memberId));
    });
    if (done !== undefined) {
      await this.publish(c, done.record, 'uploader');
    }
    return done?.record;
  }

  private leaveUploads(record: ItemRecord): [string, Promise<unknown>] {
    return [
      'leave upload index',
      this.deps.uploads.remove({
        clipboardId: record.clipboardId,
        itemId: record.id,
      }),
    ];
  }

  /** Makes blobs due now, and those that were `uploading` once more later. */
  private async makeDue(
    keys: readonly string[],
    uploading: readonly string[],
    now: number,
  ): Promise<void> {
    const { blobs, config } = this.deps;
    await blobs.set(uploading.map(againEntry), now + config.items.uploadUrlTtl);
    await blobs.set(keys, now);
  }

  private inBackground(work: () => Promise<void>): void {
    void work().catch((err: unknown) =>
      log.error('items: deleting blobs failed; the sweep tries again', {
        error: errorName(err),
      }),
    );
  }
}
