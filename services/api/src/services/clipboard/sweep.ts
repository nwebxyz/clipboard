import { Item_State, Member_Status } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { errorName, log } from '../../log';
import { closeTimeOf } from '../../stores/clipboards';
import type { OpenInvite } from '../../stores/openInvites';
import type { OpenUpload } from '../../stores/openUploads';
import type { SeenIndex } from '../../stores/seenIndex';
import { uploaderStream } from '../item/rules';
import { Repeat } from '../repeat';
import type { ClipboardDomain } from './domain';
import { close, dueReason, isOpen, moveMember } from './rules';

/*
 * The close sweep (docs/clipboards.md, "When a clipboard closes"): every
 * instance takes the clipboards that are due from the close-time index every
 * CLIPBOARD_SWEEP_INTERVAL and closes them, so a clipboard closes on time even
 * when no stream watches it. Instances race safely: closing is a
 * compare-and-set, and the first one wins. A clipboard it finds closed or
 * expired is one nobody cleaned up after: it deletes the items that are left.
 *
 * It also ends invites whose device went offline (docs/joining.md, "What each
 * store holds"): an invite last confirmed online PRESENCE_TTL / 2 ago is
 * confirmed again while its device is online, and cancelled once it was last
 * confirmed 1.5 × PRESENCE_TTL ago, so it ends between PRESENCE_TTL and
 * 1.5 × PRESENCE_TTL after its device went offline. An upload whose tab went
 * offline fails the same way (docs/items.md, "An item").
 */

/** Entries taken from an index at once. */
const BATCH = 100;
/** Batches of clipboards in one pass at most, so it always ends; the next one goes on. */
const MAX_BATCHES = 10;

export class CloseSweep {
  private readonly repeat: Repeat;

  constructor(private readonly domain: ClipboardDomain) {
    this.repeat = new Repeat(
      'close sweep',
      domain.deps.config.clipboards.sweepInterval,
      () => this.pass(),
    );
  }

  /** Runs a pass every interval until `stop`. */
  start(): void {
    this.repeat.start();
  }

  /** Stops, once the pass running now (if any) has finished. */
  stop(): Promise<void> {
    return this.repeat.stop();
  }

  /** Closes every clipboard due by now, then ends the invites and uploads due. Returns how many clipboards it closed. */
  async pass(): Promise<number> {
    const { clipboards } = this.domain.deps;
    let closed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const ids = await clipboards.due(Date.now(), BATCH);
      const results = await Promise.all(ids.map((id) => this.closeDue(id)));
      closed += results.filter(Boolean).length;
      if (ids.length < BATCH) {
        break;
      }
    }
    await this.expireInvites();
    await this.expireUploads();
    return closed;
  }

  /** Cancels the invites whose device has been offline too long. Returns how many. */
  expireInvites(): Promise<number> {
    const { invites, presence } = this.domain.deps;
    return this.expire(
      invites,
      async (found) => {
        const online = await presence.onlineDevices([
          ...new Set(found.map((i) => i.deviceId)),
        ]);
        return (i) => online.has(i.deviceId);
      },
      (i) => this.endInvite(i),
    );
  }

  /** Fails the uploads whose tab has been offline too long. Returns how many. */
  expireUploads(): Promise<number> {
    return this.expire(
      this.domain.deps.uploads,
      async (found) => {
        const tabs = await this.tabsOf(found);
        const live = await this.domain.deps.presence.liveStreams([
          ...new Set(tabs.values()),
        ]);
        return (u) => live.has(tabs.get(u.itemId) ?? '');
      },
      (u) => this.failUpload(u),
    );
  }

  /**
   * Confirms the entries of an index whose device or tab is online, then ends
   * the ones last confirmed online 1.5 × PRESENCE_TTL ago. `end` says whether
   * it did, or undefined when it failed and the entry is still there. Returns
   * how many it ended.
   *
   * It looks at every entry that's due. The ones that wait for their end come
   * first in the index, and anyone can make many of those: with a limit, the
   * others wouldn't be confirmed, and would end at their next short disconnect.
   */
  private async expire<T>(
    index: SeenIndex<T>,
    onlineOf: (entries: readonly T[]) => Promise<(entry: T) => boolean>,
    end: (entry: T) => Promise<boolean | undefined>,
  ): Promise<number> {
    const ttl = this.domain.presenceTtl;
    const now = Date.now();
    /** Confirms the online ones, and returns the others. */
    const confirm = async (entries: readonly T[]): Promise<T[]> => {
      const isOnline = await onlineOf(entries);
      const seenAt = Date.now();
      await Promise.all(
        entries.filter(isOnline).map((e) => index.seen(e, seenAt)),
      );
      return entries.filter((e) => !isOnline(e));
    };
    // First the ones to keep: ending may take longer.
    await eachDue(
      index,
      now - ttl / 2,
      async (entries) => (await confirm(entries)).length,
    );
    let ended = 0;
    await eachDue(index, now - 1.5 * ttl, async (entries) => {
      const results = await Promise.all((await confirm(entries)).map(end));
      ended += results.filter((r) => r === true).length;
      return results.filter((r) => r === undefined).length;
    });
    return ended;
  }

  /** The stream of each upload's tab, by item ID; none when its tab isn't in the clipboard any more. */
  private async tabsOf(
    uploads: readonly OpenUpload[],
  ): Promise<Map<string, string>> {
    const { clipboards, items } = this.domain.deps;
    const byClipboard = new Map<string, Set<string>>();
    for (const { clipboardId, itemId } of uploads) {
      const ids = byClipboard.get(clipboardId) ?? new Set();
      byClipboard.set(clipboardId, ids.add(itemId));
    }
    const found = await clipboards.getMany([...byClipboard.keys()]);
    const tabs = new Map<string, string>();
    await Promise.all(
      [...found].map(async ([id, c]) => {
        const records = await items.getMany(id, [...byClipboard.get(id)!]);
        for (const record of records.values()) {
          const stream = uploaderStream(c, record);
          if (stream !== undefined) {
            tabs.set(record.id, stream);
          }
        }
      }),
    );
    return tabs;
  }

  /** Fails an upload; one that's done, or gone with its clipboard, just leaves the index. */
  private async failUpload(upload: OpenUpload): Promise<boolean | undefined> {
    const { clipboards, items, uploads } = this.domain.deps;
    const { clipboardId, itemId } = upload;
    try {
      const c = await clipboards.get(clipboardId);
      const record = await items.get(clipboardId, itemId);
      const failed =
        c !== undefined &&
        record !== undefined &&
        isOpen(c) &&
        (await this.domain.itemLife.end(c, record, Item_State.FAILED)) !==
          undefined;
      // Failing it took it out of the index; anything else, this does.
      if (!failed) {
        await uploads.remove(upload);
      }
      return failed;
    } catch (err) {
      log.error('close sweep: failing an upload failed', {
        error: errorName(err),
      });
      return undefined;
    }
  }

  /** Cancels an invite nobody holds yet; one that's gone or moved on just leaves the index. */
  private async endInvite(invite: OpenInvite): Promise<boolean | undefined> {
    try {
      const { result } = await this.domain.change(
        invite.clipboardId,
        (c, now) => {
          const m = c.members.find(
            (x) =>
              x.id === invite.memberId &&
              x.status === Member_Status.INVITED &&
              x.streamId === '',
          );
          if (m === undefined || !isOpen(c)) {
            return false;
          }
          moveMember(m, Member_Status.CANCELLED, now);
          return true;
        },
      );
      // Cancelling it took it out of the index; anything else, this does.
      if (!result) {
        await this.domain.deps.invites.remove(invite);
      }
      return result;
    } catch (err) {
      if (ConnectError.from(err).code === Code.NotFound) {
        await this.domain.deps.invites.remove(invite);
        return false;
      }
      log.error('close sweep: ending an invite failed', {
        error: errorName(err),
      });
      return undefined;
    }
  }

  /** Closes one clipboard if it's still open and due; cleans up after one that's closed or expired. */
  private async closeDue(id: string): Promise<boolean> {
    try {
      const found = await this.domain
        .change(id, (c, now) => {
          if (!isOpen(c) || closeTimeOf(c.record) > now) {
            return false;
          }
          return close(c, dueReason(c, now), now);
        })
        .catch((err: unknown) => {
          if (ConnectError.from(err).code === Code.NotFound) {
            return undefined;
          }
          throw err;
        });
      if (found?.result) {
        return true;
      }
      if (found === undefined || !isOpen(found.clipboard)) {
        await this.domain.cleanUp(id);
      }
      return false;
    } catch (err) {
      log.error('close sweep: closing a clipboard failed', {
        error: errorName(err),
      });
      return false;
    }
  }
}

/**
 * Hands every entry due by `before` to `handle`, a batch at a time. Those it
 * deals with leave the index or move past `before`; it returns how many are
 * still there, to go past them. So each is handled once, and it always ends.
 */
async function eachDue<T>(
  index: SeenIndex<T>,
  before: number,
  handle: (entries: readonly T[]) => Promise<number>,
): Promise<void> {
  let left = 0;
  for (;;) {
    const entries = await index.due(before, BATCH, left);
    if (entries.length > 0) {
      left += await handle(entries);
    }
    if (entries.length < BATCH) {
      return;
    }
  }
}
