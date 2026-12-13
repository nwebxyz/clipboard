import { KiB, MiB } from '@clipboard/config';
import type { NewItem } from '../../client/types.js';

/*
 * What the fake devices send: made up in the tab, so the bundle carries no
 * files. A file is its format's first bytes, then filler, which is enough for
 * a name, a type and a size to show; nothing here is meant to be opened.
 */

/** `size` bytes that start with `head` (one byte per character), then a filler that looks like noise. */
function bytes(head: string, size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  const start = Uint8Array.from(head, (c) => c.charCodeAt(0));
  out.set(start.subarray(0, size));
  // xorshift32: fixed, so every visit makes the same files.
  let x = size | 1;
  for (let i = start.length; i < size; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

function file(name: string, type: string, data: Uint8Array<ArrayBuffer>) {
  return new File([data], name, { type });
}

/** Sam's iPhone's photo: PNG's signature, then filler. */
export const photo = (): NewItem => ({
  kind: 'image',
  file: file(
    'IMG_2038.png',
    'image/png',
    bytes('\x89PNG\r\n\x1a\n', 240 * KiB),
  ),
});

/** Sam's iPhone's link, as text. */
export const link = (): NewItem => ({
  kind: 'text',
  text: 'https://example.com/tickets',
});

/** Papaya's report: a PDF's header, then filler. */
export const report = (): NewItem => ({
  kind: 'file',
  file: file(
    'quarterly-report.pdf',
    'application/pdf',
    bytes('%PDF-1.7\n', 300 * KiB),
  ),
});

export const secret = (): NewItem => ({
  kind: 'secret',
  text: 'orchard-lantern-7351',
});

/** Papaya's big upload, the one still on its way. */
export const holidayPhotos = (): NewItem => ({
  kind: 'file',
  file: file(
    'holiday-photos.zip',
    'application/zip',
    bytes('PK\x03\x04', 3 * MiB),
  ),
});

/** What Kiwi sends back: a text and a file. */
export const kiwiReply = (): NewItem[] => [
  {
    kind: 'text',
    text: 'Got it, thanks! My notes from the call are attached.',
  },
  {
    kind: 'file',
    file: new File(
      [
        [
          'Meeting notes',
          '',
          '- Ship the report on Friday',
          '- Share the photos in the next clipboard',
          '',
        ].join('\n'),
      ],
      'meeting-notes.txt',
      { type: 'text/plain' },
    ),
  },
];
