import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  COMPLETE_ITEM_RETRIES,
  PART_RETRIES,
  PART_UPLOADS_AT_ONCE,
} from '@clipboard/config';
import {
  type CreateItemResponse,
  type Item,
  ItemError_Reason,
  ItemErrorSchema,
  type PublicItemService,
} from '@clipboard/proto-gen';
import type { Clock } from '../clock';
import type { StreamReady } from '../ready';
import { rideOut } from './drops';
import { ContentChanged, createFingerprints } from './fingerprints';
import { isFinal, type Known, type UploadFailure } from './memory';
import {
  createPartUrls,
  createProgressPacer,
  type PartUrls,
  partsFit,
  uploadParts,
} from './upload';

/*
 * One item's upload, once CreateItem made it: the sealed body goes to storage
 * in parts through the injected `fetch` (upload.ts), progress goes to the API
 * at most once a clock second until the last part is in, and CompleteItem
 * ends it: a text or a secret, in one part, takes three calls (create,
 * upload, complete).
 *
 * A dropped connection fails nothing: every call rides it out, uncounted,
 * however long it takes (drops.ts). Error answers are counted: a part storage
 * refuses PART_RETRIES more times, or CompleteItem error answers past
 * COMPLETE_ITEM_RETRIES (unavailable, or a missing-parts list that names no
 * part of the item), fail the upload; the caller then cancels the item.
 *
 * A CompleteItem that finds parts missing (REASON_UPLOAD_INCOMPLETE) lists
 * them in `missing_parts`: storage lost parts it had confirmed. The tab sends
 * those again, then completes again. It no longer holds their bytes, so the
 * body is sealed again from its source, and each listed part goes only if
 * it's the very ciphertext first sent (fingerprints.ts). One that isn't (the
 * file changed) stops the upload, and the item is cancelled as `changed`.
 * Parts missing a second time fail the upload.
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
  failed(k: Known, failure: UploadFailure): void;
}

/** The sealed body, as first sent and sealed again from its source. */
export interface UploadBody {
  first(): ReadableStream<Uint8Array>;
  /** Once, after `first`: the same bytes unless the source changed. */
  again(): ReadableStream<Uint8Array>;
}

/**
 * The parts CompleteItem found missing, in order; `bad` when its list names
 * no part of the item's `partCount` (empty, or out of range); undefined when
 * the error isn't REASON_UPLOAD_INCOMPLETE.
 */
function missingParts(
  err: unknown,
  partCount: number,
): number[] | 'bad' | undefined {
  const e = ConnectError.from(err);
  const detail = e.findDetails(ItemErrorSchema)[0];
  if (
    e.code !== Code.FailedPrecondition ||
    detail?.reason !== ItemError_Reason.UPLOAD_INCOMPLETE
  ) {
    return undefined;
  }
  const parts = [...new Set(detail.missingParts)].sort((a, b) => a - b);
  const outside = (part: number) => part < 1 || part > partCount;
  return parts.length === 0 || parts.some(outside) ? 'bad' : parts;
}

async function putPart(
  deps: TransferDeps,
  urls: PartUrls,
  part: number,
  body: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
): Promise<void> {
  await rideOut(deps, signal, async (streamId) => {
    const url = await urls.get(part, streamId);
    const res = await deps.fetch(url, { method: 'PUT', body, signal });
    // Expired or refused: the next attempt signs a new one.
    if (res.status === 403) {
      urls.drop(part);
    }
    if (!res.ok) {
      throw new Error(`Storage refused part ${part}.`);
    }
  });
}

/**
 * CompleteItem until it answers with the item. Parts it lists missing go
 * again once through `resend`. Unavailable answers and lists that name no
 * part of the item are error answers: past COMPLETE_ITEM_RETRIES of them,
 * and on any other error, it rejects.
 */
async function complete(
  deps: TransferDeps,
  k: Known,
  partCount: number,
  resend: (parts: number[]) => Promise<void>,
): Promise<Item> {
  const signal = k.life.signal;
  let errors = 0;
  let resent = false;
  for (;;) {
    try {
      return await rideOut(deps, signal, (streamId) =>
        deps.client.completeItem({ itemId: k.item.id, streamId }, { signal }),
      );
    } catch (err) {
      const missing = missingParts(err, partCount);
      if (Array.isArray(missing) && !resent) {
        resent = true;
        await resend(missing);
        signal.throwIfAborted();
        continue;
      }
      const counted =
        missing === 'bad' ||
        (missing === undefined &&
          ConnectError.from(err).code === Code.Unavailable);
      if (!counted || ++errors > COMPLETE_ITEM_RETRIES) {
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
  body: UploadBody,
): Promise<void> {
  if (k.ended || k.cancelRequested || isFinal(k.item.state)) {
    return;
  }
  // Parts that don't fit the declared size fail the item: no byte goes.
  if (!partsFit(size, res.partSize, res.partCount)) {
    return deps.failed(k, 'network');
  }
  const signal = k.life.signal;
  const urls = createPartUrls({
    client: deps.client,
    clock: deps.clock,
    itemId: k.item.id,
    partCount: res.partCount,
    first: res.uploadUrls,
  });
  const pacer = createProgressPacer(deps.clock, (sent, ended) =>
    rideOut(deps, ended, (streamId) =>
      deps.client.updateUploadProgress(
        { itemId: k.item.id, streamId, uploadedSize: BigInt(sent) },
        { signal: ended },
      ),
    ),
  );
  const prints = createFingerprints(res.partCount);
  const put = (part: number, bytes: Uint8Array<ArrayBuffer>) =>
    putPart(deps, urls, part, bytes, signal);
  const partSize = Number(res.partSize);
  try {
    await uploadParts(body.first(), partSize, put, {
      concurrency: PART_UPLOADS_AT_ONCE,
      retries: PART_RETRIES,
      prepare: prints.keep,
      onProgress(sent) {
        if (k.upload) {
          k.upload.sent = sent;
        }
        deps.changed(k.clipboardId);
        // Storage has every part: CompleteItem comes next, and no report
        // after the last part (a short item takes three calls).
        if (sent >= size) {
          pacer.stop();
        } else {
          pacer.update(sent);
        }
      },
    });
    pacer.stop();
    signal.throwIfAborted();
    deps.complete(
      await complete(deps, k, res.partCount, (parts) =>
        sendAgain(body, partSize, parts, put, prints.check),
      ),
    );
  } catch (err) {
    deps.failed(k, err instanceof ContentChanged ? 'changed' : 'network');
  } finally {
    pacer.stop();
  }
}

/**
 * `parts` again, from the body sealed again, each only if `check` finds it's
 * the very ciphertext first sent. Rejects with ContentChanged at the first
 * that isn't, or when the body ends before the last of them.
 */
async function sendAgain(
  body: UploadBody,
  partSize: number,
  parts: number[],
  put: (part: number, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
  check: (part: number, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
): Promise<void> {
  const read = await uploadParts(body.again(), partSize, put, {
    concurrency: PART_UPLOADS_AT_ONCE,
    retries: PART_RETRIES,
    only: new Set(parts),
    prepare: check,
    // Storage had them all once: the bar stays full.
    onProgress: () => undefined,
  });
  if (read < Math.max(...parts)) {
    throw new ContentChanged();
  }
}
