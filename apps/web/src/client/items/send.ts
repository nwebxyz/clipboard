import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  type CreateItemResponse,
  type Event_Limits,
  type Item,
  Item_State,
  ItemError_Reason,
  ItemErrorSchema,
  type PublicItemService,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import type { Clock } from '../clock';
import { presenceTtlMs } from '../presenceTtl';
import { isRateLimited } from '../rateLimit';
import type { StreamReady } from '../ready';
import type { EngineDeps, NewItem } from '../types';
import type { ItemKeys } from './keys';
import {
  isFinal,
  type Known,
  type Registry,
  type UploadFailure,
} from './memory';
import { addPreview, type Outgoing, outgoing } from './outgoing';
import { createItemSeal } from './seal';
import { runUpload, type UploadBody } from './transfer';

/*
 * Adding items (docs/items.md, "Adding an item"). Each item shows at once, in
 * the order given, under a local ID. Its exact encrypted size is checked
 * against the stream's `Limits` before anything else: one over
 * `max_item_size` fails as too-large with no key made and no call. Otherwise
 * an image gets its small preview (outgoing.ts), the item gets a fresh
 * content key (seal.ts), its header is encrypted once, the key is wrapped
 * for its readers (keys.ts), and CreateItem goes out; the uploads then run
 * one at a time (transfer.ts).
 *
 * A lost CreateItem response isn't retried: the item may exist, so the tab
 * keeps its encrypted header for the presence TTL (presenceTtl.ts) and, if
 * the stream brings an item with exactly that header, takes it for its own
 * and cancels it. A rate-limited CreateItem (a bare resource_exhausted)
 * isn't retried either: the upload fails as busy, and the person sends it
 * again.
 *
 * A CancelItem that may not have reached the API goes again once the stream
 * is back, or when the item shows as uploading again, so no item stays
 * uploading for its readers after its uploader cancelled it. A bare
 * not_found counts among those: it may be about the stream the call named.
 * The tab reopens that stream (items.ts, `answered`); the cancel goes again
 * if the new stream shows the item uploading, and an item it doesn't send
 * again is swept after ITEM_REBUILD_WAIT.
 */

type ItemClient = Client<typeof PublicItemService>;

/** Codes after which the server may still have made the item. */
const MAYBE_MADE = new Set([
  Code.Unknown,
  Code.Canceled,
  Code.DeadlineExceeded,
  Code.Aborted,
  Code.Internal,
  Code.Unavailable,
  Code.DataLoss,
]);

/**
 * Codes after which a CancelItem may not have reached the API: those above,
 * and not_found, which may be about the stream it named. The item calls'
 * answers have the stream rechecked (items.ts); the cancel goes again if the
 * new stream shows the item uploading, and an item it doesn't send again is
 * swept.
 */
const MAYBE_UNSENT = new Set([...MAYBE_MADE, Code.NotFound]);

const FAILURES: Partial<Record<ItemError_Reason, UploadFailure>> = {
  [ItemError_Reason.TOO_LARGE]: 'too-large',
  [ItemError_Reason.ITEM_LIMIT]: 'item-limit',
  [ItemError_Reason.OWNER_GONE]: 'owner-gone',
};

export interface SendDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  imagePreview: EngineDeps['imagePreview'];
  registry: Registry;
  keys: ItemKeys;
  limits(): Event_Limits | null;
  /** Something about the clipboard's items changed: show it. */
  changed(clipboardId: string): void;
  /** An Item from a response, taken like a stream event. */
  take(item: Item): void;
}

export interface Sender {
  /** Adds items as `memberId` (none for the owner). Resolves once each CreateItem answered. */
  add(
    clipboardId: string,
    memberId: string | undefined,
    items: NewItem[],
  ): Promise<void>;
  /**
   * Cancels an upload of its own. Resolves too when the call may not have
   * got there: it goes again by itself.
   */
  cancel(k: Known): Promise<void>;
  /** The stream brought the item a lost CreateItem made. */
  adopted(k: Known): void;
  /** A new stream connected: cancels that may not have got there go again. */
  onConnected(): void;
  /** The stream shows its own item uploading: a cancel that may not have got there goes again. */
  onUploading(k: Known): void;
  stop(): void;
}

export function createSender(deps: SendDeps): Sender {
  const { client, ready, clock, registry, keys, changed, take } = deps;
  let seq = 0;
  /** CreateItem calls go one after another, so the server keeps their order. */
  let creates: Promise<void> = Promise.resolve();
  /** Uploads run one at a time. */
  let uploads: Promise<void> = Promise.resolve();
  const timers = new Set<number>();

  /** It failed before the server had it, or the server refused it. */
  function fail(k: Known, failure: UploadFailure) {
    if (k.upload) {
      k.upload.failed = failure;
    }
    if (!k.bound) {
      k.item = { ...k.item, state: Item_State.FAILED };
    }
    k.seal?.wipe();
    k.seal = undefined;
    changed(k.clipboardId);
  }

  /**
   * Cancels it on the API. Resolves once the API took it, or once it's kept
   * to go again (it may not have got there); rejects when the API refused.
   */
  async function cancelRemote(k: Known): Promise<void> {
    if (k.cancelSent || !k.bound || k.ended || isFinal(k.item.state)) {
      return;
    }
    k.cancelSent = true;
    k.cancelPending = false;
    k.life.abort(new Error('Cancelled.'));
    try {
      const streamId = await ready.streamId();
      take(await client.cancelItem({ itemId: k.item.id, streamId }));
    } catch (err) {
      k.cancelSent = false;
      const { code } = ConnectError.from(err);
      if (!MAYBE_UNSENT.has(code)) {
        throw err;
      }
      k.cancelPending = true;
    }
  }

  function cancelAgain(k: Known) {
    if (k.cancelPending) {
      void cancelRemote(k).catch(() => undefined);
    }
  }

  /** The item may exist: it's looked for on the stream for a while. */
  function lose(k: Known) {
    k.lost = true;
    const timer = clock.setTimeout(() => {
      timers.delete(timer);
      k.lost = false;
      k.sealedHeader = undefined;
    }, presenceTtlMs(deps.limits()));
    timers.add(timer);
  }

  function createFailed(k: Known, err: unknown) {
    const e = ConnectError.from(err);
    const reason = e.findDetails(ItemErrorSchema)[0]?.reason;
    const failure =
      (reason !== undefined && FAILURES[reason]) ||
      (isRateLimited(e) ? 'busy' : 'network');
    fail(k, failure);
    if (k.bound) {
      // The stream brought it while the call failed: it goes.
      void cancelRemote(k).catch(() => undefined);
    } else if (failure === 'network' && MAYBE_MADE.has(e.code)) {
      lose(k);
    } else {
      k.sealedHeader = undefined;
    }
  }

  async function start(o: Outgoing): Promise<void> {
    const { k } = o;
    const max = deps.limits()?.maxItemSize;
    if (max !== undefined && BigInt(o.size) > max) {
      o.text?.fill(0);
      return fail(k, 'too-large');
    }
    if (k.cancelRequested || k.ended) {
      o.text?.fill(0);
      k.item = { ...k.item, state: Item_State.CANCELLED };
      return changed(k.clipboardId);
    }
    // An image's small preview goes in its header, which is sealed next.
    if (await addPreview(o, deps.imagePreview)) {
      changed(k.clipboardId);
    }
    // A fresh key, for this item alone.
    const seal = createItemSeal(o.kind);
    k.seal = seal;
    let res: CreateItemResponse;
    let body: UploadBody;
    try {
      const encryptedHeader = await seal.sealHeader(o.header);
      if (o.text) {
        // Held sealed for the upload: sent again, it's these bytes.
        const sealed = await seal.sealBytes(o.text);
        const bytes = () => new Blob([sealed]).stream();
        body = { first: bytes, again: bytes };
      } else {
        const file = o.file!;
        body = {
          first: () => seal.sealStream(file.stream()),
          again: () => seal.resealStream(file.stream()),
        };
      }
      const wrapped = await keys.forCreate(k.clipboardId, seal);
      k.sealedHeader = encryptedHeader;
      const streamId = await ready.streamId();
      res = await client.createItem({
        clipboardId: k.clipboardId,
        streamId,
        kind: o.kind,
        size: BigInt(o.size),
        encryptedHeader,
        wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
        // Checked again now: no key for a member removed meanwhile.
        keys: keys.recheck(k.clipboardId, wrapped),
      });
    } catch (err) {
      return createFailed(k, err);
    } finally {
      o.text?.fill(0);
    }
    const item = res.item;
    if (item === undefined) {
      return fail(k, 'network');
    }
    // Over here meanwhile (its clipboard closed, the tab left): nothing to do.
    if (k.ended) {
      return;
    }
    if (!k.bound) {
      registry.bind(k, item);
    }
    k.sealedHeader = undefined;
    take(item);
    if (k.cancelRequested) {
      return void cancelRemote(k).catch(() => undefined);
    }
    uploads = uploads
      .then(() =>
        runUpload(
          { ...deps, complete: (done) => take(done), failed: onUploadFailed },
          k,
          o.size,
          res,
          body,
        ),
      )
      .catch(() => undefined);
  }

  function onUploadFailed(k: Known, failure: UploadFailure) {
    if (k.cancelRequested || k.ended || isFinal(k.item.state)) {
      return;
    }
    if (k.upload) {
      k.upload.failed = failure;
    }
    changed(k.clipboardId);
    void cancelRemote(k).catch(() => undefined);
  }

  return {
    async add(id, memberId, items) {
      // Shown at once, in order.
      const list = items.map((n) =>
        outgoing(`local:${++seq}`, id, memberId, n, clock.now()),
      );
      for (const o of list) {
        registry.add(o.k);
      }
      changed(id);
      const done = list.map((o) => {
        creates = creates.then(() => start(o)).catch(() => undefined);
        return creates;
      });
      await Promise.all(done);
    },

    async cancel(k) {
      if (!k.mine) {
        throw new Error('Only its uploader cancels an upload.');
      }
      if (isFinal(k.item.state) || k.upload?.failed) {
        return;
      }
      if (k.bound && k.item.state === Item_State.READY) {
        throw new Error('It is uploaded: delete it instead.');
      }
      k.cancelRequested = true;
      k.life.abort(new Error('Cancelled.'));
      // Not made yet: CreateItem cancels it when it answers, or never goes.
      if (k.bound) {
        await cancelRemote(k);
      }
    },

    adopted(k) {
      if (k.lost) {
        void cancelRemote(k).catch(() => undefined);
      }
    },

    onConnected() {
      for (const k of registry.all()) {
        cancelAgain(k);
      }
    },

    onUploading: cancelAgain,

    stop() {
      for (const t of timers) {
        clock.clearTimeout(t);
      }
      timers.clear();
    },
  };
}
