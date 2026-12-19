import { create } from '@bufbuild/protobuf';
import {
  type ItemHeader,
  ItemHeaderSchema,
  Item_Kind,
} from '@clipboard/proto-gen';

/** A file name is cut to this many code points. */
export const FILE_NAME_MAX = 255;

/** A text preview is the first this many code points of the text. */
export const TEXT_PREVIEW_MAX = 80;

/** An image preview of more bytes than this is left out. */
export const IMAGE_PREVIEW_MAX_BYTES = 4096;

/**
 * The first `max` code points of `s`, never cutting a surrogate pair in half (a cut by UTF-16 units
 * would leave a lone surrogate, which isn't valid text). Stops reading at `max`, so a long text isn't
 * copied into an array first.
 */
export function cutCodePoints(s: string, max: number): string {
  if (!(max > 0)) {
    return '';
  }
  let end = 0;
  let count = 0;
  for (const codePoint of s) {
    if (count === max) {
      break;
    }
    end += codePoint.length;
    count++;
  }
  return s.slice(0, end);
}

/** How many code points `s` has (not UTF-16 units: an emoji is one). */
function countCodePoints(s: string): number {
  let count = 0;
  for (const _ of s) {
    count++;
  }
  return count;
}

/**
 * The metadata that travels with an item, encrypted (see ItemHeader in header.proto). Only the fields
 * its kind has are set, the others are absent rather than empty:
 *
 * - text: `textPreview` and `textLength`, no file name
 * - file: `fileName`
 * - image: `fileName`, and `imagePreview` if there is one of at most `IMAGE_PREVIEW_MAX_BYTES`
 * - secret: neither a text preview nor a file name, only the type and size
 *
 * A text item with no `text` has no text fields. An unknown kind gets only the type and size.
 */
export function buildItemHeader(input: {
  kind: Item_Kind;
  mimeType: string;
  contentSize: bigint;
  fileName?: string;
  text?: string;
  imagePreview?: Uint8Array;
}): ItemHeader {
  const { kind, text, fileName, imagePreview } = input;
  const header = create(ItemHeaderSchema, {
    mimeType: input.mimeType,
    contentSize: input.contentSize,
  });
  if (kind === Item_Kind.TEXT && text !== undefined) {
    header.textPreview = cutCodePoints(text, TEXT_PREVIEW_MAX);
    header.textLength = countCodePoints(text);
  }
  if (
    (kind === Item_Kind.FILE || kind === Item_Kind.IMAGE) &&
    fileName !== undefined
  ) {
    header.fileName = cutCodePoints(fileName, FILE_NAME_MAX);
  }
  if (
    kind === Item_Kind.IMAGE &&
    imagePreview !== undefined &&
    imagePreview.length <= IMAGE_PREVIEW_MAX_BYTES
  ) {
    header.imagePreview = imagePreview;
  }
  return header;
}
