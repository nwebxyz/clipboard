import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeImagePreview } from './imagePreview.js';

/*
 * The image preview's decode (imagePreview.ts): the browser is asked for a
 * bitmap no wider than the preview can use, by width alone, so it keeps the
 * image's aspect ratio, and a large photo is never decoded at full size. Node
 * can't decode images: the browser's parts are stand-ins that size a bitmap
 * as a browser does.
 */

const MAX_BYTES = 4096;
/** The decode width: a 16:1 panorama's preview at MAX_BYTES pixels. */
const DECODE_WIDTH = Math.ceil(Math.sqrt(MAX_BYTES * 16));

interface Drawn {
  width: number;
  height: number;
}

/**
 * A browser with an image of `width` × `height`. `honoursResize: false`
 * is one that ignores the resize options and decodes at full size.
 */
function browser(width: number, height: number, honoursResize = true) {
  const decodes: ImageBitmapOptions[] = [];
  const canvases: Drawn[] = [];
  const closed = vi.fn();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (_file: Blob, options: ImageBitmapOptions = {}) => {
      decodes.push(options);
      let w = width;
      let h = height;
      if (honoursResize && options.resizeWidth !== undefined) {
        w = options.resizeWidth;
        h = options.resizeHeight ?? Math.round((height * w) / width);
      }
      return { width: w, height: h, close: closed };
    }),
  );
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {
        canvases.push({ width, height });
      }
      getContext() {
        return { drawImage: () => {} };
      }
      async convertToBlob() {
        return new Blob([new Uint8Array(100)], { type: 'image/jpeg' });
      }
    },
  );
  return { decodes, canvases, closed };
}

const photo = new File([new Uint8Array(10)], 'IMG_2041.JPG', {
  type: 'image/jpeg',
});

afterEach(() => vi.unstubAllGlobals());

describe('makeImagePreview', () => {
  test('a 12-megapixel landscape photo decodes at the decode width, not full size, and keeps its shape', async () => {
    const b = browser(4000, 3000);
    expect(await makeImagePreview(photo, MAX_BYTES)).toBeInstanceOf(Uint8Array);
    // Width alone: the browser works out the height from the image.
    expect(b.decodes).toEqual([
      { resizeWidth: DECODE_WIDTH, resizeQuality: 'medium' },
    ]);
    // The preview is the one a full-size decode gives: 74 × 55 for 4:3.
    expect(b.canvases[0]).toEqual({ width: 74, height: 55 });
    expect(b.closed).toHaveBeenCalledOnce();
  });

  test('a portrait photo: the same decode width, and its shape', async () => {
    const b = browser(3000, 4000);
    await makeImagePreview(photo, MAX_BYTES);
    expect(b.decodes).toEqual([
      { resizeWidth: DECODE_WIDTH, resizeQuality: 'medium' },
    ]);
    expect(b.canvases[0]).toEqual({ width: 55, height: 74 });
  });

  test('a panorama up to 16:1 still gets its whole budget', async () => {
    const b = browser(16_000, 1000);
    await makeImagePreview(photo, MAX_BYTES);
    const first = b.canvases[0]!;
    expect(first.width * first.height).toBeGreaterThan(MAX_BYTES * 0.95);
    expect(first.width * first.height).toBeLessThanOrEqual(MAX_BYTES);
  });

  test('a browser that ignores the resize options: the same preview, from the full image', async () => {
    const b = browser(4000, 3000, false);
    await makeImagePreview(photo, MAX_BYTES);
    expect(b.canvases[0]).toEqual({ width: 74, height: 55 });
  });
});
