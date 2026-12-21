import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Item_State, type ItemRecord } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { setTimeout as sleep } from 'node:timers/promises';
import { errorName, log } from '../../log';
import type { StoredClipboard } from '../../stores/clipboards';
import { settleAll } from '../settle';
import { uploadFailed, uploadIncomplete } from './errors';
import type { ItemDeps, ItemLife } from './life';
import { missingParts, uploadOf } from './rules';

/*
 * CompleteItem's work (docs/items.md, "Adding an item"): storage joins the
 * parts, and the item becomes ready. Joining a large item can take longer
 * than the caller's connection lasts, so it isn't tied to it: the join goes
 * on, and the tab's next call waits for it. One call at a time joins an item,
 * held by a lock that lasts PRESENCE_TTL and is renewed while the join runs;
 * if its instance dies, a waiting call takes over.
 */

/** How often the lock is renewed in its lifetime. */
const RENEWALS = 3;
/** How often a waiting call looks in the lock's lifetime: once a second at the default. */
const LOOKS = 60;

/** The item, ready. Undefined when it ended meanwhile. */
export async function joinParts(
  deps: ItemDeps,
  life: ItemLife,
  c: StoredClipboard,
  itemId: string,
  signal: AbortSignal,
): Promise<ItemRecord | undefined> {
  const { items, config } = deps;
  const lockTtl = config.presence.ttl;
  for (;;) {
    const record = await items.get(c.record.id, itemId);
    if (record?.state !== Item_State.UPLOADING) {
      return record;
    }
    const token = await items.takeJoin(itemId, lockTtl);
    if (token !== undefined) {
      const renew = setInterval(() => {
        items.keepJoin(itemId, token, lockTtl).catch((err: unknown) =>
          log.error('items: renewing a join failed', {
            error: errorName(err),
          }),
        );
      }, lockTtl / RENEWALS);
      try {
        return await join(deps, life, c, record);
      } finally {
        clearInterval(renew);
        // Not given up, the lock ends by itself: no reason to fail the call.
        await settleAll('items', [['end join', items.endJoin(itemId, token)]]);
      }
    }
    try {
      await sleep(lockTtl / LOOKS, undefined, { signal });
    } catch {
      throw new ConnectError('The call was cancelled.', Code.Canceled);
    }
  }
}

async function join(
  { items, storage, uploads }: ItemDeps,
  life: ItemLife,
  c: StoredClipboard,
  record: ItemRecord,
): Promise<ItemRecord | undefined> {
  const upload = uploadOf(record);
  const parts = await storage.listParts(upload);
  // No upload any more: joined already, and only the answer got lost, or gone.
  const fits =
    parts === undefined
      ? (await storage.objectSize(upload.key)) === upload.size
      : parts.reduce((sum, p) => sum + p.size, 0) <= upload.size;
  if (!fits) {
    const failed = await life.end(c, record, Item_State.FAILED);
    if (failed === undefined) {
      return undefined;
    }
    throw uploadFailed();
  }
  if (parts !== undefined) {
    const missing = missingParts(record, parts);
    if (missing.length > 0) {
      throw uploadIncomplete(missing);
    }
    await storage.completeUpload(upload, parts);
  }
  const done = await items.update(c.record.id, record.id, (r, now) => {
    if (r.state === Item_State.UPLOADING) {
      r.state = Item_State.READY;
      r.uploadedSize = r.size;
      r.readyAt = timestampFromMs(now);
      r.uploadId = '';
    }
  });
  if (done === undefined) {
    // It ended while storage was joining it, maybe after its blob was deleted.
    await life.discard(record, true);
    return undefined;
  }
  // It's ready, and everyone must hear: an entry left behind goes with the
  // next close sweep.
  const entry = { clipboardId: c.record.id, itemId: record.id };
  await settleAll('items', [['leave upload index', uploads.remove(entry)]]);
  return done.record;
}
