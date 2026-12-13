import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  COMPLETE_ITEM_RETRIES,
  PART_RETRIES,
  PART_UPLOADS_AT_ONCE,
} from '@clipboard/config';
import type {
  CreateItemResponse,
  Item,
  PublicItemService,
} from '@clipboard/proto-gen';
import type { Clock } from '../clock.js';
import type { StreamReady } from '../ready.js';
import { isFinal, type Known } from './memory.js';
import {
  createPartUrls,
  createProgressPacer,
  type PartUrls,
  partsFit,
  uploadParts,
} from './upload.js';

/*
 * One item's upload, once CreateItem made it: the sealed body goes to storage
 * in parts through the injected `fetch` (upload.ts), progress goes to the API
 * at most once a clock second until the last part is in, and CompleteItem
 * ends it: a text or a secret, in one part, takes three calls (create,
 * upload, complete). A part storage
 * refuses for good, or a CompleteItem that finds parts missing, fails the
 * upload; the caller then cancels the item.
 */

type ItemClient = Client<typeof PublicItemService>;

export interface TransferDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  changed(clipboardId: string): void;
  /** CompleteItem's answer. */
  complete(item: Item): void;
  /** The upload failed: the caller cancels the item. */
  failed(k: Known): void;
}

async function putPart(
  deps: TransferDeps,
  urls: PartUrls,
  part: number,
  body: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const url = await urls.get(part);
  const res = await deps.fetch(url, { method: 'PUT', body, signal });
  // Expired or refused: the next attempt signs a new one.
  if (res.status === 403) urls.drop(part);
  if (!res.ok) throw new Error(`Storage refused part ${part}.`);
}

async function complete(deps: TransferDeps, k: Known): Promise<Item> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await deps.client.completeItem(
        { itemId: k.item.id, streamId: await deps.ready.streamId() },
        { signal: k.life.signal },
      );
    } catch (err) {
      const { code } = ConnectError.from(err);
      if (code !== Code.Unavailable || attempt >= COMPLETE_ITEM_RETRIES) {
        throw err;
      }
    }
  }
}

/** Uploads the item of `size` encrypted bytes that CreateItem answered with `res`. */
export async function runUpload(
  deps: TransferDeps,
  k: Known,
  size: number,
  res: CreateItemResponse,
  body: () => ReadableStream<Uint8Array>,
): Promise<void> {
  if (k.ended || k.cancelRequested || isFinal(k.item.state)) return;
  // Parts that don't fit the declared size fail the item: no byte goes.
  if (!partsFit(size, res.partSize, res.partCount)) return deps.failed(k);
  const signal = k.life.signal;
  const urls = createPartUrls({
    client: deps.client,
    ready: deps.ready,
    clock: deps.clock,
    itemId: k.item.id,
    partCount: res.partCount,
    first: res.uploadUrls,
  });
  const pacer = createProgressPacer(deps.clock, async (sent) =>
    deps.client.updateUploadProgress({
      itemId: k.item.id,
      streamId: await deps.ready.streamId(),
      uploadedSize: BigInt(sent),
    }),
  );
  try {
    await uploadParts(
      body(),
      Number(res.partSize),
      (part, bytes) => putPart(deps, urls, part, bytes, signal),
      {
        concurrency: PART_UPLOADS_AT_ONCE,
        retries: PART_RETRIES,
        onProgress(sent) {
          if (k.upload) k.upload.sent = sent;
          deps.changed(k.clipboardId);
          // Storage has every part: CompleteItem comes next, and no report
          // after the last part (a short item takes three calls).
          if (sent >= size) pacer.stop();
          else pacer.update(sent);
        },
      },
    );
    pacer.stop();
    signal.throwIfAborted();
    deps.complete(await complete(deps, k));
  } catch {
    deps.failed(k);
  } finally {
    pacer.stop();
  }
}
