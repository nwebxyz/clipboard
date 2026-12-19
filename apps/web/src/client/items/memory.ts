import { type Item, type ItemHeader, Item_State } from '@clipboard/proto-gen';
import type { ItemState } from '../types';
import type { ItemSeal } from './seal';

/*
 * What the tab knows of each item, beyond what the server shows: content
 * keys, decrypted headers, revealed secrets, its own uploads and downloads.
 * Memory only. When the item ends or its clipboard closes, it's retired: its
 * keys and secret go, but a download already under way keeps the content key
 * it needs until it ends (docs/items.md, "Downloading"). When the tab leaves
 * the clipboard or stops, it's wiped: everything goes and stops at once. The
 * state the UI renders is built from it (`stateOf`).
 */

const FINAL = new Set([
  Item_State.CANCELLED,
  Item_State.FAILED,
  Item_State.DELETED,
]);

export const isFinal = (state: Item_State) => FINAL.has(state);

export type UploadFailure = NonNullable<
  NonNullable<ItemState['upload']>['failed']
>;

export interface Known {
  /** Where it sits in the registry, for good: `local:N` for this tab's own, else the server's ID. */
  readonly key: string;
  readonly clipboardId: string;
  /** This tab added it. */
  readonly mine: boolean;
  /** The server's latest view of it; for its own, a stand-in until CreateItem answers. */
  item: Item;
  /** `item` is the server's: CreateItem answered, or the stream sent it. */
  bound: boolean;
  header?: ItemHeader;
  /** Its own item's content key, which seals once (seal.ts). */
  seal?: ItemSeal;
  /** Someone else's item: its content key, unwrapped. */
  contentKey?: Uint8Array;
  /** The wrapped key tried last, so a new one (AddItemKeys) is tried too. */
  triedWrapped?: Uint8Array;
  /** Its own encrypted header, to find it on the stream after a lost CreateItem response. */
  sealedHeader?: Uint8Array;
  /** CreateItem failed in a way that may still have made it: it's cancelled once found. */
  lost: boolean;
  /** Its user cancelled it (before CreateItem answered: it never goes, or goes and is cancelled). */
  cancelRequested: boolean;
  /** CancelItem is on its way. */
  cancelSent: boolean;
  /**
   * A CancelItem that may not have reached the API: it goes again once the
   * stream is back, or when the item shows as uploading again.
   */
  cancelPending: boolean;
  upload?: { sent: number; total: number; failed?: UploadFailure };
  download?: { received: number; total: number };
  secret?: string;
  /** A Reveal on its way, which a second Reveal waits for. */
  revealing?: Promise<string>;
  /** Hidden after a reconnect until the stream sends it again. */
  stale: boolean;
  /**
   * Over for this tab (final, closed, or the tab left): no download or reveal
   * starts, and its keys and secret are gone, but for the content key of a
   * download still running.
   */
  ended: boolean;
  /**
   * Aborts its upload and a reveal when it ends, and keeps a dropped download
   * from starting again.
   */
  readonly life: AbortController;
  /** Aborts its downloads: only when it's wiped. */
  readonly reads: AbortController;
  /** Downloads running: while one does, an ended item keeps its content key. */
  downloads: number;
}

export function newKnown(
  key: string,
  clipboardId: string,
  mine: boolean,
  item: Item,
): Known {
  return {
    key,
    clipboardId,
    mine,
    item,
    bound: !mine,
    lost: false,
    cancelRequested: false,
    cancelSent: false,
    cancelPending: false,
    stale: false,
    ended: false,
    life: new AbortController(),
    reads: new AbortController(),
    downloads: 0,
  };
}

function dropContentKey(k: Known) {
  k.contentKey?.fill(0);
  k.contentKey = undefined;
}

/**
 * It's over here (a final state, or its clipboard closed): nothing new
 * starts, its own key and secret go, and its upload or reveal stops. A
 * download already under way keeps the content key until it ends
 * (`downloadEnded`); with none, the key goes now.
 */
export function retire(k: Known): void {
  k.seal?.wipe();
  k.seal = undefined;
  k.secret = undefined;
  k.revealing = undefined;
  k.sealedHeader = undefined;
  k.ended = true;
  k.life.abort(new Error('This item is over here.'));
  if (k.downloads === 0) {
    dropContentKey(k);
  }
}

/** One of its downloads ended: an ended item's content key goes with the last. */
export function downloadEnded(k: Known): void {
  k.downloads--;
  if (k.ended && k.downloads === 0) {
    dropContentKey(k);
  }
}

/** Drops its keys and secret, and stops everything it has running, downloads too. */
export function wipe(k: Known): void {
  retire(k);
  k.download = undefined;
  k.reads.abort(new Error('This item is over here.'));
  dropContentKey(k);
}

/** Its own upload, still running here: not failed, not cancelled. */
export const uploadRunning = (k: Known) =>
  k.mine &&
  !k.ended &&
  !k.cancelRequested &&
  k.upload?.failed === undefined &&
  k.item.state === Item_State.UPLOADING;

/** What the UI shows for it. */
export function stateOf(k: Known): ItemState {
  const { item } = k;
  const s: ItemState = {
    item,
    mine: k.mine,
    // This tab can download or reveal it: someone else's, with its key and
    // header. Its own items aren't (the uploader holds no wrapped key); their
    // header still shows.
    readable:
      !k.mine &&
      !k.ended &&
      !isFinal(item.state) &&
      k.header !== undefined &&
      k.contentKey !== undefined,
  };
  if (k.header) {
    s.header = k.header;
  }
  const uploading = item.state === Item_State.UPLOADING && !k.ended;
  if (k.mine && k.upload && (uploading || k.upload.failed)) {
    s.upload = { ...k.upload };
  } else if (!k.mine && uploading) {
    s.upload = { sent: Number(item.uploadedSize), total: Number(item.size) };
  }
  if (k.download) {
    s.download = { ...k.download };
  }
  if (k.secret !== undefined) {
    s.secret = k.secret;
  }
  return s;
}

/** The items the tab knows, by where they sit and by server ID. */
export interface Registry {
  /** One clipboard's, in the order the tab first knew them. */
  in(clipboardId: string): Known[];
  all(): Known[];
  /** By server ID, or the local ID of its own not answered yet. */
  get(id: string): Known | undefined;
  add(k: Known): void;
  /** CreateItem answered, or the stream brought it: it has a server ID now. */
  bind(k: Known, item: Item): void;
  remove(k: Known): void;
}

export function createRegistry(): Registry {
  const byKey = new Map<string, Known>();
  const byServerId = new Map<string, Known>();
  return {
    in: (clipboardId) =>
      [...byKey.values()].filter((k) => k.clipboardId === clipboardId),
    all: () => [...byKey.values()],
    get: (id) => byServerId.get(id) ?? byKey.get(id),
    add(k) {
      byKey.set(k.key, k);
      if (k.bound) {
        byServerId.set(k.item.id, k);
      }
    },
    bind(k, item) {
      k.item = item;
      k.bound = true;
      byServerId.set(item.id, k);
    },
    remove(k) {
      byKey.delete(k.key);
      if (byServerId.get(k.item.id) === k) {
        byServerId.delete(k.item.id);
      }
    },
  };
}
