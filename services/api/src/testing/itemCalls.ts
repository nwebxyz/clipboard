import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  type CreateItemRequestSchema,
  type CreateItemResponse,
  Item_Kind,
  type ItemRecord,
  Member_Status,
  type UploadUrl,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { partSizeOf } from '../stores/storage';
import { newId } from '../services/clipboard/rules';
import type { TestTab } from './clipboardCalls';
import { memberRecord } from './clipboardFixtures';
import type { ServicesApi } from './harness';

/*
 * Item calls for tests through a test API: a member without the steps of
 * joining, and an item added and uploaded the way a tab does it.
 */

export const HEADER = new Uint8Array(40).fill(5);
export const KEY = new Uint8Array(60).fill(6);

/** Makes `tab` a joined member of the clipboard, and returns its entry's ID. */
export async function joinAs(
  api: ServicesApi,
  clipboardId: string,
  tab: TestTab,
  status = Member_Status.JOINED,
): Promise<string> {
  const now = Date.now();
  const deviceId = tab.device.id;
  const member = memberRecord({ id: newId(), clipboardId, now, deviceId });
  member.streamId = tab.id;
  member.status = status;
  member.joinedAt = timestampFromMs(now);
  await api.stores.clipboards.update(clipboardId, (c) => {
    c.members.push(member);
  });
  return member.id;
}

/** CreateItem from `tab`: a 10-byte file, unless `init` says otherwise. */
export function addItem(
  tab: TestTab,
  clipboardId: string,
  init: MessageInitShape<typeof CreateItemRequestSchema> = {},
): Promise<CreateItemResponse> {
  return tab.items().createItem({
    clipboardId,
    streamId: tab.id,
    kind: Item_Kind.FILE,
    size: 10n,
    encryptedHeader: HEADER,
    wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
    ...init,
  });
}

/** PUTs each part to its URL, in the exact size signed into it. */
export function putParts(
  api: ServicesApi,
  { item, partSize }: CreateItemResponse,
  urls: readonly UploadUrl[],
): void {
  const upload = { size: Number(item!.size), partSize: Number(partSize) };
  for (const { part, url } of urls) {
    const body = new Uint8Array(partSizeOf(upload, part)).fill(part);
    const status = api.stores.storage.put(url, body);
    if (status !== 200) {
      throw new Error(`part ${part}: HTTP ${status}`);
    }
  }
}

/** Adds an item, uploads it and completes it. Returns its ID. */
export async function addReady(
  api: ServicesApi,
  tab: TestTab,
  clipboardId: string,
  init: MessageInitShape<typeof CreateItemRequestSchema> = {},
): Promise<string> {
  const created = await addItem(tab, clipboardId, init);
  putParts(api, created, created.uploadUrls);
  const itemId = created.item!.id;
  await tab.items().completeItem({ itemId, streamId: tab.id });
  return itemId;
}

/** The item as stored, live. */
export async function storedItem(
  api: ServicesApi,
  itemId: string,
): Promise<ItemRecord | undefined> {
  const clipboardId = await api.stores.items.clipboardOf(itemId);
  return clipboardId === undefined
    ? undefined
    : api.stores.items.get(clipboardId, itemId);
}
