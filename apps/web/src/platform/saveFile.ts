import { DOWNLOAD_IN_MEMORY_MAX, MINUTE } from '@clipboard/config';
import type { DownloadSink } from '../client/types.js';

/*
 * Where a download goes on this device. Up to DOWNLOAD_IN_MEMORY_MAX it's
 * held in memory and saved as a Blob once it's whole. A bigger one streams
 * to a file the person picks, where the browser has a save picker (desktop
 * Chrome and Edge); elsewhere it doesn't start, and the card says why. The
 * picker needs the click's user gesture, so `chooseSink` opens it before
 * anything is awaited: call it first thing in the click handler, before the
 * engine's download.
 */

export const TOO_BIG_TO_DOWNLOAD =
  'This file is too big to download in this browser. Try desktop Chrome or Edge.';

/**
 * How long a saved Blob's URL stays valid: Safari and some Firefox versions
 * read it after the click returns, and drop the download if it's gone.
 */
export const OBJECT_URL_KEPT = MINUTE;

/** A download too big for memory, in a browser with no save picker. */
export class TooBigToDownloadError extends Error {
  constructor() {
    super(TOO_BIG_TO_DOWNLOAD);
    this.name = 'TooBigToDownloadError';
  }
}

/** The File System Access API's save picker, where the browser has it. */
interface SaveFilePicker {
  showSaveFilePicker?(options: {
    suggestedName: string;
  }): Promise<Pick<FileSystemFileHandle, 'createWritable'>>;
}

/**
 * The sink for a download of `size` bytes named `name`. Rejects with
 * TooBigToDownloadError when it's too big for memory and there's no
 * picker, and with the picker's AbortError when the person closes it
 * (`isCancelled`).
 */
export function chooseSink(size: bigint, name: string): Promise<DownloadSink> {
  if (size <= BigInt(DOWNLOAD_IN_MEMORY_MAX)) {
    return Promise.resolve({ kind: 'memory' });
  }
  const picker = (window as Window & SaveFilePicker).showSaveFilePicker;
  if (picker === undefined) {
    return Promise.reject(new TooBigToDownloadError());
  }
  // Called now, inside the click: after an await the gesture is gone.
  return picker({ suggestedName: name }).then((handle) => ({
    kind: 'writable',
    // A dropped download starts over from the first byte and opens the file
    // again: it starts empty each time.
    open: () => handle.createWritable({ keepExistingData: false }),
  }));
}

/** The person closed the save picker without choosing a file. */
export function isCancelled(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** Saves a downloaded Blob as `name`, the way a download link does. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Once the browser has surely started saving it.
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_KEPT);
}
