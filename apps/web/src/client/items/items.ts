import type { Client } from '@connectrpc/connect';
import { bytesEqual, decryptHeader } from '@clipboard/crypto';
import {
  Clipboard_State,
  type Event_Limits,
  type Item,
  Item_State,
  type PublicItemService,
} from '@clipboard/proto-gen';
import type { ItemsView } from '../clipboardsView.js';
import type { Clock } from '../clock.js';
import type { Records } from '../joining/records.js';
import type { StreamReady } from '../ready.js';
import { logViewer } from '../snapshot.js';
import type { ClipboardState, DownloadSink, NewItem } from '../types.js';
import { type DownloadDeps, downloadItem, revealSecret } from './download.js';
import { createItemKeys } from './keys.js';
import {
  createRegistry,
  isFinal,
  type Known,
  newKnown,
  stateOf,
  uploadRunning,
  wipe,
} from './memory.js';
import { createSender } from './send.js';

/*
 * The tab's items (docs/items.md): what the stream and the item calls bring,
 * the keys and secrets the tab holds for them, and the item actions. The
 * pieces: send.ts adds, transfer.ts and upload.ts upload, download.ts reads,
 * keys.ts decides whose keys, memory.ts holds what only this tab knows.
 *
 * The tab takes only items it can account for: the owner tab members' items
 * (its own it knows already), a member tab the owner's. An item that ends
 * stays in the list with its final state, its keys and secret gone. A
 * clipboard that closes keeps its items, unreadable, with every key and
 * secret gone; a clipboard the tab leaves takes them all with it. After a
 * reconnect the list is rebuilt from what the stream sends again.
 */

type ItemClient = Client<typeof PublicItemService>;

/** After a reconnect, items the stream hasn't sent again by then are gone. */
export const REBUILD_MS = 10_000;

export interface ItemsDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  records: Records;
  view: ItemsView;
  limits(): Event_Limits | null;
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
  add(id: string, items: NewItem[]): Promise<void>;
  cancel(itemId: string): Promise<void>;
  delete(itemId: string): Promise<void>;
  download(itemId: string, sink: DownloadSink): Promise<Blob | void>;
  revealSecret(itemId: string): Promise<string>;
  stop(): void;
}

export function createItems(deps: ItemsDeps): Items {
  const { client, ready, clock, view } = deps;
  const registry = createRegistry();
  const keys = createItemKeys(deps);
  /** Items this member tab logged its own download of. */
  const downloaded = new Set<string>();
  let rebuild: number | undefined;

  function publish(id: string) {
    const list = registry.in(id).filter((k) => !k.stale);
    const seen = list.filter((k) => k.bound).map((k) => k.item);
    view.setItems(id, list.map(stateOf), seen);
  }

  /** Someone else's item: its content key and header, once it can have them. */
  async function open(k: Known) {
    const wrapped = k.item.wrappedKey;
    if (k.mine || k.ended || k.contentKey || !wrapped?.length) return;
    if (k.triedWrapped && bytesEqual(k.triedWrapped, wrapped)) return;
    k.triedWrapped = new Uint8Array(wrapped);
    const key = await keys.unwrap(k);
    if (key === undefined) return;
    try {
      const header = await decryptHeader(
        key,
        k.item.kind,
        k.item.encryptedHeader,
      );
      if (k.ended) throw new Error('over');
      k.contentKey = key;
      k.header = header;
    } catch {
      key.fill(0);
      return;
    }
    publish(k.clipboardId);
  }

  /** Whether this tab takes an item it doesn't know. */
  function accepts(id: string, item: Item): boolean {
    if (keys.owner(id)) return item.memberId !== undefined;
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
    if (k === undefined) return undefined;
    registry.bind(k, item);
    k.sealedHeader = undefined;
    sender.adopted(k);
    return k;
  }

  function take(item: Item) {
    const id = item.clipboardId;
    if (view.find(id)?.clipboard.state !== Clipboard_State.OPEN) return;
    let k = registry.get(item.id);
    // A final state is final: nothing after it counts.
    if (k && (k.clipboardId !== id || isFinal(k.item.state))) return;
    k ??= adopt(item);
    if (k === undefined) {
      if (isFinal(item.state) || !accepts(id, item)) return;
      k = newKnown(item.id, id, false, item);
      registry.add(k);
    }
    k.stale = false;
    k.item = item;
    if (isFinal(item.state)) {
      wipe(k);
    } else if (!k.mine) {
      void open(k);
    } else if (item.state === Item_State.READY && !keys.owner(id)) {
      // A member's key served its one reader: it isn't needed any more.
      k.seal?.wipe();
      k.seal = undefined;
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

  const dl: DownloadDeps = {
    client,
    ready,
    fetch: deps.fetch,
    changed: (k) => publish(k.clipboardId),
    started(k) {
      const s = view.find(k.clipboardId);
      if (s?.role !== 'member' || downloaded.has(k.item.id)) return;
      const viewer = logViewer('member', s.clipboard);
      if (viewer?.role !== 'member') return;
      downloaded.add(k.item.id);
      view.appendLog(k.clipboardId, [
        {
          atMs: clock.now(),
          kind: 'downloaded',
          memberId: viewer.memberId,
          itemId: k.item.id,
        },
      ]);
    },
  };

  /** Drops every item of the clipboard, keys and secrets first. */
  function drop(id: string) {
    for (const k of registry.in(id)) {
      wipe(k);
      registry.remove(k);
      downloaded.delete(k.item.id);
    }
    keys.forget(id);
  }

  function find(itemId: string): Known {
    const k = registry.get(itemId);
    if (k === undefined) throw new Error('Unknown item.');
    return k;
  }

  function sweep() {
    rebuild = undefined;
    const ids = new Set<string>();
    for (const k of registry.all()) {
      if (!k.stale) continue;
      wipe(k);
      registry.remove(k);
      ids.add(k.clipboardId);
    }
    for (const id of ids) publish(id);
  }

  return {
    onItem: take,

    onSnapshot(s) {
      const id = s.clipboard.id;
      const known = registry.in(id);
      if (s.clipboard.state === Clipboard_State.CLOSED) {
        // Closed for good: the items stay, unreadable, keys and secrets gone.
        for (const k of known) wipe(k);
        keys.forget(id);
        if (known.length > 0) publish(id);
        return;
      }
      if (s.role !== 'owner' && s.role !== 'member') {
        // Its entry ended, or it's another tab's: it holds nothing here.
        if (known.length === 0) return;
        drop(id);
        return publish(id);
      }
      keys.fill(id, known);
      for (const k of known) void open(k);
    },

    onConnected() {
      const ids = new Set<string>();
      for (const k of registry.all()) {
        // Its own upload still running goes on, shown: a reconnect keeps the
        // tab's uploads (docs/items.md), and is never swept, which would
        // leave the server's item uploading with nobody to finish it.
        if (!k.bound || uploadRunning(k)) continue;
        k.stale = true;
        ids.add(k.clipboardId);
      }
      for (const id of ids) publish(id);
      if (rebuild !== undefined) clock.clearTimeout(rebuild);
      rebuild = clock.setTimeout(sweep, REBUILD_MS);
    },

    onApproved(id, memberId) {
      for (const k of registry.in(id)) {
        if (k.mine || k.item.memberId !== memberId || k.contentKey) continue;
        // Its key can be unwrapped now, with the key just approved.
        k.triedWrapped = undefined;
        void open(k);
      }
      keys.fill(id, registry.in(id));
    },

    forget: drop,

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
      const k = registry.get(itemId);
      if (k === undefined) {
        const err = new Error('Unknown item.');
        if (sink.kind === 'writable') {
          await sink.stream.abort(err).catch(() => undefined);
        }
        throw err;
      }
      return downloadItem(dl, k, sink);
    },

    revealSecret: async (itemId) => revealSecret(dl, find(itemId)),

    stop() {
      if (rebuild !== undefined) clock.clearTimeout(rebuild);
      rebuild = undefined;
      sender.stop();
      for (const k of registry.all()) wipe(k);
    },
  };
}
