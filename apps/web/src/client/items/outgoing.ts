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
import { buildItemHeader } from '@clipboard/protocol';
import type { NewItem } from '../types.js';
import { type Known, newKnown } from './memory.js';

/*
 * An item on its way, before CreateItem: the stand-in the tab shows under a
 * local ID, with its plaintext header and its exact encrypted size.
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
