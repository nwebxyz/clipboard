import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { encryptedSize, utf8 } from '@clipboard/crypto';
import {
  Item_Kind,
  Item_State,
  type ItemHeader,
  ItemSchema,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { buildItemHeader, IMAGE_PREVIEW_MAX_BYTES } from '@clipboard/protocol';
import type { EngineDeps, NewItem } from '../types';
import { type Known, newKnown } from './memory';

/*
 * An item on its way, before CreateItem: the stand-in the tab shows under a
 * local ID, with its plaintext header and its exact encrypted size. An
 * image's header gets a small preview (docs/items.md, "its encrypted header
 * (file name, type, a small preview)") before it's sealed, when the
 * platform can make one within IMAGE_PREVIEW_MAX_BYTES.
 */

const KINDS = {
  file: Item_Kind.FILE,
  image: Item_Kind.IMAGE,
  text: Item_Kind.TEXT,
  secret: Item_Kind.SECRET,
} as const;

const TEXT_TYPE = 'text/plain;charset=utf-8';
const FILE_TYPE = 'application/octet-stream';

/** One item on its way: its stand-in, header and plaintext. */
export interface Outgoing {
  k: Known;
  kind: Item_Kind;
  header: ItemHeader;
  size: number;
  file?: File;
  text?: Uint8Array;
}

/** The UTF-8 length of `text`, as `utf8` encodes it, with no copy made. */
function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    // A lone surrogate is encoded as U+FFFD: three bytes.
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** `n`'s exact encrypted size, as `outgoing` gives it, without encoding a text. */
export function encryptedSizeOf(n: NewItem): number {
  return encryptedSize('file' in n ? n.file.size : utf8Length(n.text));
}

/** `n`'s stand-in in clipboard `id`, sent as `memberId` (none for the owner). */
export function outgoing(
  localId: string,
  id: string,
  memberId: string | undefined,
  n: NewItem,
  nowMs: number,
): Outgoing {
  const kind = KINDS[n.kind];
  const file = 'file' in n ? n.file : undefined;
  const text = 'text' in n ? utf8(n.text) : undefined;
  const plainSize = file ? file.size : (text?.length ?? 0);
  const header = buildItemHeader({
    kind,
    mimeType: file ? file.type || FILE_TYPE : TEXT_TYPE,
    contentSize: BigInt(plainSize),
    fileName: file?.name,
    text: n.kind === 'text' ? n.text : undefined,
  });
  const size = encryptedSize(plainSize);
  const item = create(ItemSchema, {
    id: localId,
    clipboardId: id,
    memberId,
    kind,
    size: BigInt(size),
    state: Item_State.UPLOADING,
    wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
    createdAt: timestampFromMs(nowMs),
  });
  const k = newKnown(item.id, id, true, item);
  k.header = header;
  k.upload = { sent: 0, total: size };
  return { k, kind, header, size, file, text };
}

/**
 * Puts an image's preview in its header, made by `make` within
 * IMAGE_PREVIEW_MAX_BYTES. Left out when the image can't be decoded or the
 * preview is too large (the field is optional). Whether it was added.
 */
export async function addPreview(
  o: Outgoing,
  make: EngineDeps['imagePreview'],
): Promise<boolean> {
  if (o.kind !== Item_Kind.IMAGE || o.file === undefined) {
    return false;
  }
  let preview: Uint8Array | undefined;
  try {
    preview = await make(o.file, IMAGE_PREVIEW_MAX_BYTES);
  } catch {
    // Not an image the platform decodes: no preview.
    return false;
  }
  const header = buildItemHeader({
    kind: o.kind,
    mimeType: o.header.mimeType,
    contentSize: o.header.contentSize,
    fileName: o.file.name,
    imagePreview: preview,
  });
  if (header.imagePreview === undefined) {
    return false;
  }
  o.header = header;
  o.k.header = header;
  return true;
}
