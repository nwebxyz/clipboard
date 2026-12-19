/**
 * How wide an image (width : height) still gets a preview of its whole
 * budget: the decode is as wide as such an image's first preview.
 */
const WIDEST_FULL_PREVIEW = 16;

/**
 * The engine's image preview maker (`EngineDeps.imagePreview`): the browser
 * decodes the image small, it's drawn smaller, and encoded as a JPEG of at
 * most `maxBytes` (IMAGE_PREVIEW_MAX_BYTES from `@clipboard/protocol`). The
 * decode is given a width only, so the browser keeps the image's aspect
 * ratio, and a large photo is never decoded at full size: as wide as the
 * first preview of a 16:1 panorama, which fits any image's first preview up
 * to that shape. (A smaller image is scaled up to that width, so a tiny one's
 * preview may have more pixels than it has.) The preview starts at about one
 * pixel per byte of the budget, never more than the decoded bitmap has, and
 * halves the pixels until the JPEG fits. Undefined when the browser can't decode the file,
 * can't encode a JPEG, or nothing fits. What it makes goes only into the
 * item's encrypted header. The drawing is tested by hand in a browser (node
 * and jsdom can't decode images).
 */
export async function makeImagePreview(
  file: File,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas !== 'function' ||
    !(maxBytes > 0)
  ) {
    return undefined;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, {
      resizeWidth: Math.ceil(Math.sqrt(maxBytes * WIDEST_FULL_PREVIEW)),
      resizeQuality: 'medium',
    });
  } catch {
    return undefined;
  }
  try {
    const { width, height } = bitmap;
    if (width === 0 || height === 0) {
      return undefined;
    }
    let scale = Math.min(1, Math.sqrt(maxBytes / (width * height)));
    for (;;) {
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const context = canvas.getContext('2d');
      if (context === null) {
        return undefined;
      }
      context.drawImage(bitmap, 0, 0, w, h);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg' });
      // A browser that can't encode JPEG gives another type: no preview.
      if (blob.type !== 'image/jpeg') {
        return undefined;
      }
      if (blob.size <= maxBytes) {
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (w === 1 && h === 1) {
        return undefined;
      }
      // Half the pixels.
      scale /= Math.SQRT2;
    }
  } catch {
    return undefined;
  } finally {
    bitmap.close();
  }
}
