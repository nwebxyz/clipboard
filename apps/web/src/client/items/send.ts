import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { type Client, Code, ConnectError } from '@connectrpc/connect';
import { encryptedSize, utf8 } from '@clipboard/crypto';
import {
  type CreateItemResponse,
  type Event_Limits,
  type Item,
  Item_Kind,
  Item_State,
  ItemError_Reason,
  ItemErrorSchema,
  type ItemHeader,
  ItemSchema,
  type PublicItemService,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { buildItemHeader } from '@clipboard/protocol';
import type { Clock } from '../clock.js';
import type { StreamReady } from '../ready.js';
import { PRESENCE_TTL_MS } from '../stream.js';
import type { NewItem } from '../types.js';
import type { ItemKeys } from './keys.js';
import {
  isFinal,
  type Known,
  newKnown,
  type Registry,
  type UploadFailure,
} from './memory.js';
import { createItemSeal } from './seal.js';
import { runUpload } from './transfer.js';

/*
 * Adding items (docs/items.md, "Adding an item"). Each item shows at once, in
 * the order given, under a local ID. Its exact encrypted size is checked
 * against the stream's `Limits` before anything else: one over
 * `max_item_size` fails as too-large with no key made and no call. Otherwise
 * it gets a fresh content key (seal.ts), its header is encrypted once, the
 * key is wrapped for its readers (keys.ts), and CreateItem goes out; the
 * uploads then run one at a time (transfer.ts).
 *
 * A lost CreateItem response isn't retried: the item may exist, so the tab
 * keeps its encrypted header for PRESENCE_TTL and, if the stream brings an
 * item with exactly that header, takes it for its own and cancels it.
 */

type ItemClient = Client<typeof PublicItemService>;

const KINDS = {
  file: Item_Kind.FILE,
  image: Item_Kind.IMAGE,
  text: Item_Kind.TEXT,
  secret: Item_Kind.SECRET,
} as const;

const TEXT_TYPE = 'text/plain;charset=utf-8';
const FILE_TYPE = 'application/octet-stream';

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
  /** Cancels an upload of its own. */
  cancel(k: Known): Promise<void>;
  /** The stream brought the item a lost CreateItem made. */
  adopted(k: Known): void;
  stop(): void;
}

/** One item on its way: its stand-in, header and plaintext. */
interface Outgoing {
  k: Known;
  kind: Item_Kind;
  header: ItemHeader;
  size: number;
  file?: File;
  text?: Uint8Array;
}

export function createSender(deps: SendDeps): Sender {
  const { client, ready, clock, registry, keys, changed, take } = deps;
  let seq = 0;
  /** CreateItem calls go one after another, so the server keeps their order. */
  let creates: Promise<void> = Promise.resolve();
  /** Uploads run one at a time. */
  let uploads: Promise<void> = Promise.resolve();
  const timers = new Set<number>();

  function outgoing(
    id: string,
    memberId: string | undefined,
    n: NewItem,
  ): Outgoing {
    const kind = KINDS[n.kind];
    const file = 'file' in n ? n.file : undefined;
    const text = 'text' in n ? utf8(n.text) : undefined;
    const plainSize = file ? file.size : (text?.length ?? 0);
    const header = buildItemHeader({
      kind,
      mimeType: file ? file.type || FILE_TYPE : TEXT_TYPE,
      contentSize: BigInt(plainSize),
      fileName: file?.name,
      text: n.kind === 'text' ? n.text : undefined,
    });
    const size = encryptedSize(plainSize);
    const item = create(ItemSchema, {
      id: `local:${++seq}`,
      clipboardId: id,
      memberId,
      kind,
      size: BigInt(size),
      state: Item_State.UPLOADING,
      wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
      createdAt: timestampFromMs(clock.now()),
    });
    const k = newKnown(item.id, id, true, item);
    k.header = header;
    k.upload = { sent: 0, total: size };
    return { k, kind, header, size, file, text };
  }

  /** It failed before the server had it, or the server refused it. */
  function fail(k: Known, failure: UploadFailure) {
    if (k.upload) k.upload.failed = failure;
    if (!k.bound) k.item = { ...k.item, state: Item_State.FAILED };
    k.seal?.wipe();
    k.seal = undefined;
    changed(k.clipboardId);
  }

  async function cancelRemote(k: Known): Promise<void> {
    if (k.cancelSent || !k.bound || isFinal(k.item.state)) return;
    k.cancelSent = true;
    k.life.abort(new Error('Cancelled.'));
    try {
      take(
        await client.cancelItem({
          itemId: k.item.id,
          streamId: await ready.streamId(),
        }),
      );
    } catch (err) {
      k.cancelSent = false;
      throw err;
    }
  }

  /** The item may exist: it's looked for on the stream for a while. */
  function lose(k: Known) {
    k.lost = true;
    const timer = clock.setTimeout(() => {
      timers.delete(timer);
      k.lost = false;
      k.sealedHeader = undefined;
    }, PRESENCE_TTL_MS);
    timers.add(timer);
  }

  function createFailed(k: Known, err: unknown) {
    const e = ConnectError.from(err);
    const reason = e.findDetails(ItemErrorSchema)[0]?.reason;
    const failure = (reason !== undefined && FAILURES[reason]) || 'network';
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
    // A fresh key, for this item alone.
    const seal = createItemSeal(o.kind);
    k.seal = seal;
    let res: CreateItemResponse;
    let body: () => ReadableStream<Uint8Array>;
    try {
      const encryptedHeader = await seal.sealHeader(o.header);
      if (o.text) {
        const sealed = await seal.sealBytes(o.text);
        body = () => new Blob([sealed]).stream();
      } else {
        const file = o.file!;
        body = () => seal.sealStream(file.stream());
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
    if (item === undefined) return fail(k, 'network');
    if (!k.bound) registry.bind(k, item);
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

  function onUploadFailed(k: Known) {
    if (k.cancelRequested || k.ended || isFinal(k.item.state)) return;
    if (k.upload) k.upload.failed = 'network';
    changed(k.clipboardId);
    void cancelRemote(k).catch(() => undefined);
  }

  return {
    async add(id, memberId, items) {
      // Shown at once, in order.
      const list = items.map((n) => outgoing(id, memberId, n));
      for (const o of list) registry.add(o.k);
      changed(id);
      const done = list.map((o) => {
        creates = creates.then(() => start(o)).catch(() => undefined);
        return creates;
      });
      await Promise.all(done);
    },

    async cancel(k) {
      if (!k.mine) throw new Error('Only its uploader cancels an upload.');
      if (isFinal(k.item.state) || k.upload?.failed) return;
      if (k.bound && k.item.state === Item_State.READY) {
        throw new Error('It is uploaded: delete it instead.');
      }
      k.cancelRequested = true;
      k.life.abort(new Error('Cancelled.'));
      // Not made yet: CreateItem cancels it when it answers, or never goes.
      if (k.bound) await cancelRemote(k);
    },

    adopted(k) {
      if (k.lost) void cancelRemote(k).catch(() => undefined);
    },

    stop() {
      for (const t of timers) clock.clearTimeout(t);
      timers.clear();
    },
  };
}
