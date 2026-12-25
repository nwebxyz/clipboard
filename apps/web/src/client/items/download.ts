import type { Client } from '@connectrpc/connect';
import { createDecryptStream, decryptBytes } from '@clipboard/crypto';
import {
  Item_Kind,
  Item_State,
  type PublicItemService,
} from '@clipboard/proto-gen';
import type { Clock } from '../clock';
import type { StreamReady } from '../ready';
import type { DownloadSink } from '../types';
import { rideOut } from './drops';
import { downloadEnded, type Known } from './memory';

/*
 * Reading someone else's item (docs/items.md, "Downloading"): a short-lived
 * URL from the API, the ciphertext from storage through the injected `fetch`,
 * and decryption chunk by chunk on the way into the sink.
 *
 * The decrypt stream hands out each chunk once it checks out, so a body that
 * fails late has already given authentic early chunks. Then everything goes:
 * a memory sink gets no Blob, and the stream a writable sink opened is
 * aborted, which tells it to throw away what it wrote. The same happens when
 * the tab leaves the clipboard or the user cancels while the download runs.
 *
 * A download whose connection drops (drops.ts) doesn't resume: what it got
 * goes as above, its progress shows nothing again, and it starts again from
 * the first byte with a fresh URL, after the next RECONNECT_BACKOFF step,
 * uncounted; a try that received bytes starts the steps again. Only a fetch
 * that failed, or a body that broke off, is a drop. An error answer from
 * storage or the API ends it, and so does the sink failing to open or to
 * take what comes (whatever error it throws): the body is cancelled, and the
 * caller gets the sink's own error. It doesn't start again once the item,
 * its clipboard or the tab has ended, or the user cancelled.
 *
 * A download already under way when its item is deleted or its clipboard
 * closes may finish (docs/transfer-protocol.md, "When a clipboard closes"):
 * its URL was issued in time, and the item keeps its content key until the
 * download ends (memory.ts, `retire`). No new download or reveal starts then.
 *
 * A secret is fetched once and kept in memory (docs/transfer-protocol.md,
 * "Item kinds"): a second Reveal asks nobody. A reveal still on its way when
 * its item ends stops, and keeps nothing.
 *
 * Once the item is here whole and decrypted, or a download or reveal that
 * asked for it gives up, `ended` says which: it's what "downloaded" means to
 * the uploader (reports.ts).
 */

type ItemClient = Client<typeof PublicItemService>;

export interface DownloadDeps {
  client: ItemClient;
  ready: StreamReady;
  clock: Clock;
  fetch: typeof fetch;
  /** Its progress or secret changed: show it. */
  changed(k: Known): void;
  /** A download or reveal is about to ask the API for it. */
  started(k: Known): void;
  /**
   * The download or reveal that `started` ended, with no other running:
   * `completed` when all of it is here, decrypted.
   */
  ended(k: Known, completed: boolean): void;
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
async function fetchBody(
  deps: DownloadDeps,
  k: Known,
  streamId: string,
  signal: AbortSignal,
): Promise<Response> {
  const { url } = await deps.client.getDownloadUrl(
    { itemId: k.item.id, streamId },
    { signal },
  );
  signal.throwIfAborted();
  const res = await deps.fetch(url, { signal });
  if (!res.ok || res.body === null) {
    throw new Error('Storage refused the download.');
  }
  return res;
}

/**
 * Counts the ciphertext bytes as they arrive, for the progress bar, and
 * tells `progressed` the try got somewhere.
 */
function counter(deps: DownloadDeps, k: Known, progressed: () => void) {
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.length > 0) {
        progressed();
      }
      if (k.download) {
        k.download.received += chunk.length;
        deps.changed(k);
      }
      controller.enqueue(chunk);
    },
  });
}

/** The sink failed: the download ends with `error`, never a drop. */
class SinkFailed extends Error {
  constructor(readonly error: unknown) {
    super('The sink failed.');
  }
}

/** Opens the sink's stream; a failure cancels the body it was for. */
async function openSink(
  sink: Extract<DownloadSink, { kind: 'writable' }>,
  body: ReadableStream<Uint8Array>,
): Promise<WritableStream<Uint8Array>> {
  try {
    return await sink.open();
  } catch (err) {
    await body.cancel(err).catch(() => undefined);
    throw new SinkFailed(err);
  }
}

/**
 * `inner`, whose own failures come out as SinkFailed, so that a TypeError
 * of the sink's isn't taken for a dropped connection. An abort goes through
 * as it is: it tells the sink to throw away what it wrote.
 */
function guarded(
  inner: WritableStream<Uint8Array>,
): WritableStream<Uint8Array> {
  const writer = inner.getWriter();
  const failing = async (step: Promise<void>) => {
    try {
      await step;
    } catch (err) {
      throw new SinkFailed(err);
    }
  };
  return new WritableStream<Uint8Array>({
    write: (chunk) => failing(writer.write(chunk)),
    close: () => failing(writer.close()),
    abort: (reason) => writer.abort(reason).catch(() => undefined),
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return chunks;
      }
      chunks.push(new Uint8Array(value));
    }
  } catch (err) {
    // Authentic or not, none of it is used.
    for (const c of chunks) {
      c.fill(0);
    }
    throw err;
  }
}

/** A signal that aborts once any of `signals` does; `done` stops listening. */
function either(...signals: (AbortSignal | undefined)[]) {
  const all = new AbortController();
  const offs = signals.map((s) => {
    if (s === undefined) {
      return () => undefined;
    }
    const abort = () => all.abort(s.reason);
    if (s.aborted) {
      abort();
    } else {
      s.addEventListener('abort', abort, { once: true });
    }
    return () => s.removeEventListener('abort', abort);
  });
  return { signal: all.signal, done: () => offs.forEach((off) => off()) };
}

export async function downloadItem(
  deps: DownloadDeps,
  k: Known,
  sink: DownloadSink,
): Promise<Blob | void> {
  const key = readable(k);
  const mimeType = k.header?.mimeType ?? '';
  const progress = { received: 0, total: Number(k.item.size) };
  // A try stops when the item is wiped or the user cancels: one whose item
  // ends meanwhile may finish.
  const reading = either(k.reads.signal, sink.signal);
  // Between tries, the item's end stops it too.
  const between = either(reading.signal, k.life.signal);
  k.download = progress;
  k.downloads++;
  deps.changed(k);
  deps.started(k);
  let completed = false;
  try {
    const got = await rideOut(
      deps,
      between.signal,
      async (streamId, progressed) => {
        try {
          const res = await fetchBody(deps, k, streamId, reading.signal);
          const body = res.body!;
          if (sink.kind === 'writable') {
            const out = guarded(await openSink(sink, body));
            const plain = body
              .pipeThrough(counter(deps, k, progressed))
              .pipeThrough(createDecryptStream(key));
            // On any failure, drop or abort, pipeTo aborts what it opened.
            await plain.pipeTo(out, { signal: reading.signal });
            return;
          }
          const plain = body
            .pipeThrough(counter(deps, k, progressed))
            .pipeThrough(createDecryptStream(key));
          return new Blob(await collect(plain), { type: mimeType });
        } catch (err) {
          // Nothing of a failed try is kept: its progress goes at once.
          if (progress.received > 0) {
            progress.received = 0;
            deps.changed(k);
          }
          throw err;
        }
      },
    );
    completed = true;
    return got;
  } catch (err) {
    throw err instanceof SinkFailed ? err.error : err;
  } finally {
    reading.done();
    between.done();
    downloadEnded(k);
    if (completed || k.downloads === 0) {
      deps.ended(k, completed);
    }
    if (k.download === progress) {
      k.download = undefined;
      deps.changed(k);
    }
  }
}

export async function revealSecret(
  deps: DownloadDeps,
  k: Known,
): Promise<string> {
  if (k.secret !== undefined) {
    return k.secret;
  }
  if (k.revealing) {
    return k.revealing;
  }
  if (k.item.kind !== Item_Kind.SECRET) {
    throw new Error('Not a secret.');
  }
  const key = readable(k);
  deps.started(k);
  const reveal = (async () => {
    const streamId = await deps.ready.streamId();
    const res = await fetchBody(deps, k, streamId, k.life.signal);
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
  let completed = false;
  try {
    const text = await reveal;
    completed = true;
    return text;
  } finally {
    if (k.revealing === reveal) {
      k.revealing = undefined;
    }
    deps.ended(k, completed);
  }
}
