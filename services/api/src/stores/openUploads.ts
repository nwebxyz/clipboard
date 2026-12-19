import { type EntryKeys, memorySeenIndex, type SeenIndex } from './seenIndex';

/*
 * The open-upload index (docs/items.md, "An item"): the uploads still
 * running, each with when its tab was last confirmed online.
 */

export interface OpenUpload {
  readonly clipboardId: string;
  readonly itemId: string;
}

export type OpenUploadStore = SeenIndex<OpenUpload>;

/** An upload as one index entry: its two IDs, neither of which holds a `/`. */
export const uploadKeys: EntryKeys<OpenUpload> = {
  toKey: (upload) => `${upload.clipboardId}/${upload.itemId}`,
  fromKey(key) {
    const [clipboardId, itemId, ...rest] = key.split('/');
    if (!clipboardId || !itemId || rest.length > 0) {
      return undefined;
    }
    return { clipboardId, itemId };
  },
};

/** An in-memory OpenUploadStore for unit tests. Never used by a running API. */
export const memoryOpenUploadStore = (): OpenUploadStore =>
  memorySeenIndex(uploadKeys);
