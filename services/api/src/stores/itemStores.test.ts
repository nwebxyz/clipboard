import { describeBlobExpiryStore } from '../testing/blobExpiryStoreContract';
import { describeItemStore, ENDED_MS } from '../testing/itemStoreContract';
import { describeSeenIndex } from '../testing/seenIndexContract';
import { memoryBlobExpiryStore } from './blobExpiry';
import { memoryItemStore } from './items';
import { memoryOpenUploadStore } from './openUploads';

const done = async () => {};

describeItemStore('memory', async (clock) => ({
  items: memoryItemStore({ endedMs: ENDED_MS, clock }),
  close: done,
}));

describeSeenIndex(
  'OpenUploadStore: memory',
  (n) => ({ clipboardId: `c${n}`, itemId: `i${n}` }),
  async () => ({ index: memoryOpenUploadStore(), close: done }),
);

describeBlobExpiryStore('memory', async () => ({
  blobs: memoryBlobExpiryStore(),
  close: done,
}));
