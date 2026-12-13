/**
 * The engine's image preview maker (`EngineDeps.imagePreview`): the browser
 * decodes the image, it's drawn small, and encoded as a JPEG of at most
 * `maxBytes` (IMAGE_PREVIEW_MAX_BYTES from `@clipboard/protocol`). It starts
 * at about one pixel per byte of that budget, never more than the image has,
 * and halves the pixels until the JPEG fits. Undefined when the browser
 * can't decode the file, can't encode a JPEG, or nothing fits. What it makes
 * goes only into the item's encrypted header. Tested by hand in a browser
 * (node and jsdom can't decode images).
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
    bitmap = await createImageBitmap(file);
  } catch {
    return undefined;
  }
  try {
    const { width, height } = bitmap;
    if (width === 0 || height === 0) return undefined;
    let scale = Math.min(1, Math.sqrt(maxBytes / (width * height)));
    for (;;) {
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const context = canvas.getContext('2d');
      if (context === null) return undefined;
      context.drawImage(bitmap, 0, 0, w, h);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg' });
      // A browser that can't encode JPEG gives another type: no preview.
      if (blob.type !== 'image/jpeg') return undefined;
      if (blob.size <= maxBytes) {
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (w === 1 && h === 1) return undefined;
      // Half the pixels.
      scale /= Math.SQRT2;
    }
  } catch {
    return undefined;
  } finally {
    bitmap.close();
  }
}
