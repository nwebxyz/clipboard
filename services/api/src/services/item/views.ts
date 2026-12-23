import { create } from '@bufbuild/protobuf';
import { type Item, type ItemRecord, ItemSchema } from '@clipboard/proto-gen';
import { isUploader, readerOf, type Role } from './rules';

/*
 * Each tab's own view of an item (docs/items.md, "Who sees what"): the owner
 * tab sees its own items with their readers, and every member's with its key;
 * a joined member the owner's items it holds a key for, and its own, whose one
 * reader is the owner. Nobody learns of another member's items.
 */

/** What every view has, the final one too. */
const common = (record: ItemRecord) => ({
  id: record.id,
  clipboardId: record.clipboardId,
  ...(record.memberId === undefined ? {} : { memberId: record.memberId }),
  kind: record.kind,
  size: record.size,
  state: record.state,
  uploadedSize: record.uploadedSize,
  wrapAlgorithm: record.wrapAlgorithm,
  ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
  ...(record.readyAt === undefined ? {} : { readyAt: record.readyAt }),
  ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
});

/** A live item as the role sees it, or undefined when it doesn't see it. */
export function itemView(record: ItemRecord, role: Role): Item | undefined {
  const uploader = isUploader(record, role);
  const key = readerOf(record, role);
  if (!uploader && key === undefined) {
    return undefined;
  }
  return create(ItemSchema, {
    ...common(record),
    encryptedHeader: record.encryptedHeader,
    ...(key === undefined ? {} : { wrappedKey: key.wrappedKey }),
    // Who holds a key, and who downloaded it, is the uploader's to see.
    readers: uploader
      ? record.readers.map((r) => ({
          memberId: r.memberId ?? '',
          ...(r.downloadedAt === undefined
            ? {}
            : { downloadedAt: r.downloadedAt }),
          ...(r.downloadingSince === undefined
            ? {}
            : { downloadingSince: r.downloadingSince }),
        }))
      : [],
  });
}

/** The final state of an item that ended: no header and no key, since the API has neither any more. */
export const endedView = (record: ItemRecord): Item =>
  create(ItemSchema, common(record));
