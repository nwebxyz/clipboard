// @vitest-environment jsdom
import { DOWNLOAD_IN_MEMORY_MAX, MINUTE } from '@clipboard/config';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  chooseSink,
  isCancelled,
  OBJECT_URL_KEPT,
  saveBlob,
  TOO_BIG_TO_DOWNLOAD,
  TooBigToDownloadError,
} from './saveFile';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'showSaveFilePicker');
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

const MAX = BigInt(DOWNLOAD_IN_MEMORY_MAX);

describe('chooseSink', () => {
  test('up to DOWNLOAD_IN_MEMORY_MAX: in memory, and no picker', async () => {
    const showSaveFilePicker = vi.fn();
    Object.assign(window, { showSaveFilePicker });
    await expect(chooseSink(MAX, 'a.bin')).resolves.toEqual({
      kind: 'memory',
    });
    expect(showSaveFilePicker).not.toHaveBeenCalled();
  });

  test('bigger: the picker opens at once, inside the click, before any wait', async () => {
    const writable = new WritableStream<Uint8Array>();
    const createWritable = vi.fn(async () => writable);
    const showSaveFilePicker = vi.fn(async () => ({ createWritable }));
    Object.assign(window, { showSaveFilePicker });
    const pending = chooseSink(MAX + 1n, 'big.mov');
    // Called synchronously: the click's user gesture is still there.
    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: 'big.mov',
    });
    const sink = await pending;
    expect(sink.kind).toBe('writable');
    expect(createWritable).not.toHaveBeenCalled();
    if (sink.kind !== 'writable') {
      throw new Error('not writable');
    }
    await expect(sink.open()).resolves.toBe(writable);
    // A dropped download starts over: the file is opened again, empty.
    await sink.open();
    expect(createWritable).toHaveBeenCalledTimes(2);
    expect(createWritable).toHaveBeenNthCalledWith(1, {
      keepExistingData: false,
    });
    expect(createWritable).toHaveBeenNthCalledWith(2, {
      keepExistingData: false,
    });
  });

  test('bigger, without a picker: refused with the message, and nothing starts', async () => {
    const err = await chooseSink(MAX + 1n, 'big.mov').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TooBigToDownloadError);
    expect((err as Error).message).toBe(
      'This file is too big to download in this browser. Try desktop Chrome or Edge.',
    );
    expect(TOO_BIG_TO_DOWNLOAD).toBe((err as Error).message);
  });

  test('a picker closed without choosing is a cancel', async () => {
    const abort = new DOMException('The user aborted a request.', 'AbortError');
    Object.assign(window, {
      showSaveFilePicker: vi.fn(async () => Promise.reject(abort)),
    });
    const err = await chooseSink(MAX + 1n, 'big.mov').catch((e: unknown) => e);
    expect(err).toBe(abort);
    expect(isCancelled(err)).toBe(true);
    expect(isCancelled(new Error('other'))).toBe(false);
  });
});

describe('saveBlob', () => {
  test('downloads the Blob under its name', () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const clicked: { href: string; download: string; inPage: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({
        href: this.href,
        download: this.download,
        inPage: document.body.contains(this),
      });
    });
    const blob = new Blob(['x']);
    saveBlob(blob, 'notes.txt');
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(clicked).toEqual([
      { href: 'blob:x', download: 'notes.txt', inPage: true },
    ]);
    expect(document.querySelector('a[download]')).toBeNull();
  });

  test('keeps the URL long enough for slower browsers to start the download', () => {
    vi.useFakeTimers();
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    saveBlob(new Blob(['x']), 'notes.txt');
    vi.advanceTimersByTime(OBJECT_URL_KEPT - 1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:x');
    expect(OBJECT_URL_KEPT).toBe(MINUTE);
  });
});
