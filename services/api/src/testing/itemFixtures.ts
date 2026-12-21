import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Item_Kind,
  Item_State,
  type ItemRecord,
  ItemRecordSchema,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { blobKey } from '../stores/storage';

/** An item that's uploading, for store tests, with times relative to `now`. */
export function itemRecord(options: {
  id: string;
  clipboardId: string;
  now: number;
  memberId?: string;
  size?: number;
}): ItemRecord {
  const { id, clipboardId, now, memberId } = options;
  return create(ItemRecordSchema, {
    id,
    clipboardId,
    ...(memberId === undefined ? {} : { memberId }),
    kind: Item_Kind.FILE,
    size: BigInt(options.size ?? 100),
    encryptedHeader: new Uint8Array(40).fill(3),
    state: Item_State.UPLOADING,
    wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
    readers: [
      memberId === undefined
        ? { memberId: 'm1', wrappedKey: new Uint8Array(60).fill(4) }
        : { wrappedKey: new Uint8Array(60).fill(4) },
    ],
    createdAt: timestampFromMs(now),
    streamId: 'stream-1',
    publicIp: '203.0.113.7',
    storageKey: blobKey(clipboardId, id),
    uploadId: 'upload-1',
    partSize: 10n,
    partCount: 10,
    blobExpiresAt: timestampFromMs(now + 86_400_000),
    updatedAt: timestampFromMs(now),
  });
}
