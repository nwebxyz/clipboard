import type { Client } from '@connectrpc/connect';
import { createDecryptStream, decryptBytes } from '@clipboard/crypto';
import {
  Item_Kind,
  Item_State,
  type PublicItemService,
} from '@clipboard/proto-gen';
import type { StreamReady } from '../ready.js';
import type { DownloadSink } from '../types.js';
import type { Known } from './memory.js';

/*
 * Reading someone else's item (docs/items.md, "Downloading"): a short-lived
 * URL from the API, the ciphertext from storage through the injected `fetch`,
 * and decryption chunk by chunk on the way into the sink.
 *
 * The decrypt stream hands out each chunk once it checks out, so a body that
 * fails late has already given authentic early chunks. Then everything goes:
 * a memory sink gets no Blob, and a writable sink is aborted, which tells it
 * to throw away what it wrote. The same happens when the item ends, its
 * clipboard closes or the tab leaves it while the download runs.
 *
 * A secret is fetched once and kept in memory (docs/transfer-protocol.md,
 * "Item kinds"): a second Reveal asks nobody.
 */

type ItemClient = Client<typeof PublicItemService>;

export interface DownloadDeps {
  client: ItemClient;
  ready: StreamReady;
  fetch: typeof fetch;
  /** Its progress or secret changed: show it. */
  changed(k: Known): void;
  /** The API gave a download URL: the first one is this tab's download. */
  started(k: Known): void;
}

/** Its content key, while it can be read; throws otherwise. */
function readable(k: Known): Uint8Array {
  const key = k.contentKey;
  const ready = k.item.state === Item_State.READY;
  if (k.mine || k.ended || key === undefined || !ready || !k.header) {
    throw new Error("This item can't be downloaded now.");
  }
  return key;
}

/** Fetches its ciphertext from storage, through a URL the API signs. */
async function fetchBody(deps: DownloadDeps, k: Known): Promise<Response> {
  const signal = k.life.signal;
  const { url } = await deps.client.getDownloadUrl(
    { itemId: k.item.id, streamId: await deps.ready.streamId() },
    { signal },
  );
  deps.started(k);
  signal.throwIfAborted();
  const res = await deps.fetch(url, { signal });
  if (!res.ok || res.body === null) {
    throw new Error('Storage refused the download.');
  }
  return res;
}

/** Counts the ciphertext bytes as they arrive, for the progress bar. */
function counter(deps: DownloadDeps, k: Known) {
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (k.download) {
        k.download.received += chunk.length;
        deps.changed(k);
      }
      controller.enqueue(chunk);
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return chunks;
      chunks.push(new Uint8Array(value));
    }
  } catch (err) {
    // Authentic or not, none of it is used.
    for (const c of chunks) c.fill(0);
    throw err;
  }
}

export async function downloadItem(
  deps: DownloadDeps,
  k: Known,
  sink: DownloadSink,
): Promise<Blob | void> {
  let piping = false;
  try {
    const key = readable(k);
    const mimeType = k.header?.mimeType ?? '';
    const progress = { received: 0, total: Number(k.item.size) };
    k.download = progress;
    deps.changed(k);
    try {
      const res = await fetchBody(deps, k);
      const plain = res
        .body!.pipeThrough(counter(deps, k))
        .pipeThrough(createDecryptStream(key));
      if (sink.kind === 'writable') {
        piping = true;
        // On any failure or abort, pipeTo aborts the sink.
        await plain.pipeTo(sink.stream, { signal: k.life.signal });
        return;
      }
      return new Blob(await collect(plain), { type: mimeType });
    } finally {
      if (k.download === progress) {
        k.download = undefined;
        deps.changed(k);
      }
    }
  } catch (err) {
    if (sink.kind === 'writable' && !piping) {
      await sink.stream.abort(err).catch(() => undefined);
    }
    throw err;
  }
}

export async function revealSecret(
  deps: DownloadDeps,
  k: Known,
): Promise<string> {
  if (k.secret !== undefined) return k.secret;
  if (k.revealing) return k.revealing;
  if (k.item.kind !== Item_Kind.SECRET) throw new Error('Not a secret.');
  const key = readable(k);
  const reveal = (async () => {
    const res = await fetchBody(deps, k);
    const plain = await decryptBytes(
      key,
      new Uint8Array(await res.arrayBuffer()),
    );
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
      k.life.signal.throwIfAborted();
      k.secret = text;
      deps.changed(k);
      return text;
    } finally {
      plain.fill(0);
    }
  })();
  k.revealing = reveal;
  try {
    return await reveal;
  } finally {
    if (k.revealing === reveal) k.revealing = undefined;
  }
}
