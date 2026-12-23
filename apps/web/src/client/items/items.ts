import { type Client, Code, type ConnectError } from '@connectrpc/connect';
import { ITEM_REBUILD_WAIT } from '@clipboard/config';
import { bytesEqual } from '@clipboard/crypto';
import {
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Event_Limits,
  type Item,
  Item_State,
  PublicItemService,
} from '@clipboard/proto-gen';
import type { ItemsView } from '../clipboardsView';
import type { Clock } from '../clock';
import type { Records } from '../joining/records';
import type { StreamReady } from '../ready';
import { logViewer } from '../snapshot';
import type {
  ClipboardState,
  DownloadSink,
  EngineDeps,
  NewItem,
} from '../types';
import type { ItemCall } from './answers';
import { downloadItem, revealSecret } from './download';
import { createItemKeys } from './keys';
import {
  createRegistry,
  isFinal,
  type Known,
  newKnown,
  retire,
  stateOf,
  uploadRunning,
  wipe,
} from './memory';
import { createReading } from './reading';
import { createSender } from './send';

/*
 * The tab's items (docs/items.md): what the stream and the item calls bring,
 * the keys and secrets the tab holds for them, and the item actions. The
 * pieces: send.ts adds, transfer.ts and upload.ts upload, reading.ts opens
 * and download.ts reads, keys.ts decides whose keys, memory.ts holds what
 * only this tab knows.
 *
 * The tab takes only items it can account for: the owner tab members' items
 * (its own it knows already), a member tab the owner's. An item that ends
 * stays in the list with its final state, its keys and secret gone. When a
 * clipboard closes, its items go with every key and secret; one with a
 * download still running stays until that download ends (memory.ts,
 * `retire`), and the clipboard leaves the state only then
 * (`downloadsDone`). A clipboard the tab leaves takes them all with it at
 * once, downloads included. After a reconnect the list is rebuilt from what
 * the stream sends again.
 */

type ItemClient = Client<typeof PublicItemService>;

export interface ItemsDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  imagePreview: EngineDeps['imagePreview'];
  records: Records;
  view: ItemsView;
  limits(): Event_Limits | null;
  /** Someone else's item opened here: a member tab was let in. */
  opened(clipboardId: string): void;
  /**
   * A bare not_found answered a call that named `streamId`: the stream is
   * reopened, if it's still the open one, to see what's gone.
   */
  recheck(streamId: string): void;
}

export interface Items {
  /** An item from the stream. */
  onItem(item: Item): void;
  /** After each clipboard snapshot is in the state. */
  onSnapshot(s: ClipboardState): void;
  /** A new stream connected: the list is rebuilt from what it sends. */
  onConnected(): void;
  /** The owner's user approved or let in a member. */
  onApproved(id: string, memberId: string): void;
  /** The clipboard left the state. */
  forget(id: string): void;
  /**
   * Resolves once the downloads running in the clipboard have ended; undefined
   * when none runs.
   */
  downloadsDone(id: string): Promise<void> | undefined;
  add(id: string, items: NewItem[]): Promise<void>;
  cancel(itemId: string): Promise<void>;
  delete(itemId: string): Promise<void>;
  download(itemId: string, sink: DownloadSink): Promise<Blob | void>;
  revealSecret(itemId: string): Promise<string>;
  /**
   * An item call's error answer, before its caller sees it (answers.ts).
   * The clipboard has closed (REASON_CLOSED): it goes at once, as its closed
   * snapshot would take it. A bare not_found can't tell an unknown clipboard
   * or item from an unknown stream: the stream is rechecked, and the new one
   * shows what's gone (a closed snapshot, an item it doesn't send again). A
   * bare failed_precondition (cancel a ready item, delete or download an
   * uploading one) changes nothing here: the item is as the stream shows it,
   * and its next event says how it is.
   */
  answered(call: ItemCall, err: ConnectError): void;
  stop(): void;
}

export function createItems(deps: ItemsDeps): Items {
  const { client, ready, clock, view } = deps;
  const registry = createRegistry();
  const keys = createItemKeys(deps);
  const reading = createReading({ ...deps, keys, changed: publish });
  const { open } = reading;
  let rebuild: number | undefined;
  /** Closed clipboards waiting for their downloads to end. */
  const waiting = new Map<string, () => void>();

  const downloadingIn = (id: string) =>
    registry.in(id).some((k) => k.downloads > 0);

  /** A download ended: a clipboard waiting for its downloads may go now. */
  function settle(id: string) {
    const done = waiting.get(id);
    if (done === undefined || downloadingIn(id)) {
      return;
    }
    waiting.delete(id);
    done();
  }

  function publish(id: string) {
    const list = registry.in(id).filter((k) => !k.stale);
    const seen = list.filter((k) => k.bound).map((k) => k.item);
    view.setItems(id, list.map(stateOf), seen);
  }

  /** Whether this tab takes an item it doesn't know. */
  function accepts(id: string, item: Item): boolean {
    if (keys.owner(id)) {
      return item.memberId !== undefined;
    }
    return keys.joined(id) !== undefined && item.memberId === undefined;
  }

  /** Its own item whose CreateItem hasn't answered, found by its header. */
  function adopt(item: Item): Known | undefined {
    const k = registry
      .in(item.clipboardId)
      .find(
        (x) =>
          x.mine &&
          !x.bound &&
          x.sealedHeader !== undefined &&
          bytesEqual(x.sealedHeader, item.encryptedHeader),
      );
    if (k === undefined) {
      return undefined;
    }
    registry.bind(k, item);
    k.sealedHeader = undefined;
    sender.adopted(k);
    return k;
  }

  function take(item: Item) {
    const id = item.clipboardId;
    if (view.find(id)?.clipboard.state !== Clipboard_State.OPEN) {
      return;
    }
    let k = registry.get(item.id);
    // A final state is final: nothing after it counts.
    if (k && (k.clipboardId !== id || isFinal(k.item.state))) {
      return;
    }
    k ??= adopt(item);
    if (k === undefined) {
      if (isFinal(item.state) || !accepts(id, item)) {
        return;
      }
      k = newKnown(item.id, id, false, item);
      registry.add(k);
    }
    k.stale = false;
    k.item = item;
    if (isFinal(item.state)) {
      // A download already under way may finish.
      retire(k);
    } else if (!k.mine) {
      void open(k);
    } else if (item.state === Item_State.READY && !keys.owner(id)) {
      // A member's key served its one reader: it isn't needed any more.
      k.seal?.wipe();
      k.seal = undefined;
    } else if (item.state === Item_State.UPLOADING) {
      sender.onUploading(k);
    }
    keys.fill(id, registry.in(id));
    publish(id);
  }

  const sender = createSender({
    ...deps,
    registry,
    keys,
    changed: publish,
    take,
  });

  /** Drops every item of the clipboard, keys and secrets first. */
  function drop(id: string) {
    for (const k of registry.in(id)) {
      wipe(k);
      registry.remove(k);
      reading.forget(k.item.id);
    }
    keys.forget(id);
  }

  function find(itemId: string): Known {
    const k = registry.get(itemId);
    if (k === undefined) {
      throw new Error('Unknown item.');
    }
    return k;
  }

  function sweep() {
    rebuild = undefined;
    const ids = new Set<string>();
    for (const k of registry.all()) {
      if (!k.stale) {
        continue;
      }
      // It ended while the stream was away: a download under way may finish.
      retire(k);
      registry.remove(k);
      ids.add(k.clipboardId);
    }
    for (const id of ids) {
      publish(id);
    }
  }

  return {
    onItem: take,

    onSnapshot(s) {
      const id = s.clipboard.id;
      const known = registry.in(id);
      if (s.clipboard.state === Clipboard_State.CLOSED) {
        // Closed for good: every item goes with its keys and secret, but one
        // still downloading, which keeps its key until the download ends.
        for (const k of known) {
          retire(k);
          if (k.downloads > 0) {
            continue;
          }
          registry.remove(k);
          reading.forget(k.item.id);
        }
        keys.forget(id);
        if (known.length > 0) {
          publish(id);
        }
        return;
      }
      if (s.role !== 'owner' && s.role !== 'member') {
        // Its entry ended, or it's another tab's: it holds nothing here.
        if (known.length === 0) {
          return;
        }
        drop(id);
        return publish(id);
      }
      keys.fill(id, known);
      reading.onSnapshot(id);
      for (const k of known) {
        void open(k);
      }
    },

    onConnected() {
      const ids = new Set<string>();
      for (const k of registry.all()) {
        // Its own upload still running goes on, shown: a reconnect keeps the
        // tab's uploads (docs/items.md), and is never swept, which would
        // leave the server's item uploading with nobody to finish it.
        if (!k.bound || uploadRunning(k)) {
          continue;
        }
        k.stale = true;
        ids.add(k.clipboardId);
      }
      for (const id of ids) {
        publish(id);
      }
      if (rebuild !== undefined) {
        clock.clearTimeout(rebuild);
      }
      // Items the stream hasn't sent again by then are gone.
      rebuild = clock.setTimeout(sweep, ITEM_REBUILD_WAIT);
      sender.onConnected();
    },

    onApproved(id, memberId) {
      for (const k of registry.in(id)) {
        if (k.mine || k.item.memberId !== memberId || k.contentKey) {
          continue;
        }
        // Its key can be unwrapped now, with the key just approved.
        k.triedWrapped = undefined;
        void open(k);
      }
      keys.fill(id, registry.in(id));
    },

    forget: drop,

    downloadsDone(id) {
      if (!downloadingIn(id)) {
        return undefined;
      }
      return new Promise<void>((resolve) => {
        const before = waiting.get(id);
        waiting.set(id, () => {
          before?.();
          resolve();
        });
      });
    },

    async add(id, items) {
      const s = view.find(id);
      if (s?.clipboard.state !== Clipboard_State.OPEN) {
        throw new Error('This clipboard is not open.');
      }
      let memberId: string | undefined;
      if (keys.owner(id) === undefined) {
        const viewer = logViewer('member', s.clipboard);
        if (!keys.joined(id) || viewer?.role !== 'member') {
          throw new Error('This tab may not send here.');
        }
        memberId = viewer.memberId;
      }
      await sender.add(id, memberId, items);
    },

    cancel: async (itemId) => sender.cancel(find(itemId)),

    async delete(itemId) {
      const k = find(itemId);
      const owner = keys.owner(k.clipboardId) !== undefined;
      if (!k.mine && !owner) {
        throw new Error('Only its uploader or the owner deletes an item.');
      }
      if (!k.bound || k.item.state !== Item_State.READY) {
        throw new Error('Only a ready item is deleted.');
      }
      take(
        await client.deleteItem({
          itemId: k.item.id,
          streamId: await ready.streamId(),
        }),
      );
    },

    async download(itemId, sink) {
      // Unknown: nothing opened, nothing asked.
      const k = find(itemId);
      return downloadItem(reading.downloads, k, sink).finally(() =>
        settle(k.clipboardId),
      );
    },

    revealSecret: async (itemId) =>
      revealSecret(reading.downloads, find(itemId)),

    answered(call, err) {
      const reason = err.findDetails(ClipboardErrorSchema)[0]?.reason;
      if (reason === ClipboardError_Reason.CLOSED) {
        const k =
          call.itemId === undefined ? undefined : registry.get(call.itemId);
        const id = call.clipboardId ?? k?.clipboardId;
        if (id !== undefined) {
          view.dropClosed(id);
        }
        return;
      }
      // Once the stream it named is gone, not_found was about the stream:
      // recheck does nothing then.
      if (err.code === Code.NotFound && call.streamId !== undefined) {
        deps.recheck(call.streamId);
      }
    },

    stop() {
      if (rebuild !== undefined) {
        clock.clearTimeout(rebuild);
      }
      rebuild = undefined;
      sender.stop();
      for (const k of registry.all()) {
        wipe(k);
      }
    },
  };
}
