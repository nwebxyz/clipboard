import { Item_State, Member_Status } from '@clipboard/proto-gen';
import { afterEach, expect, test } from 'vitest';
import { topics } from '../../stores/events';
import { newDevice, type TestDevice } from '../../testing/callers';
import {
  createFrom,
  openTab,
  type TabOptions,
  type TestTab,
} from '../../testing/clipboardCalls';
import { startServicesApi, type ServicesApi } from '../../testing/harness';
import {
  addItem,
  addReady,
  HEADER,
  joinAs,
  KEY,
  storedItem,
} from '../../testing/itemCalls';
import { itemRecord } from '../../testing/itemFixtures';
import { newId } from '../clipboard/rules';

/*
 * Items on the stream (docs/items.md, "Who sees what"): what a tab gets when
 * it opens or joins, how changes arrive, and how an item ends.
 */

let api: ServicesApi | undefined;
const tabs: TestTab[] = [];
afterEach(async () => {
  for (const tab of tabs.splice(0)) {
    await tab.close();
  }
  await api?.close();
  api = undefined;
});

async function tab(device?: TestDevice, options: TabOptions = {}) {
  const opened = await openTab(api!, device ?? (await newDevice()), options);
  tabs.push(opened);
  return opened;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than a change may wait at the default STREAM_EVENT_INTERVAL, 1 s. */
const QUIET = 1300;

/** An owner tab with a clipboard, on an API of its own. */
async function owned(env: Record<string, string> = {}) {
  api = await startServicesApi({ env });
  const owner = await tab();
  return { owner, clipboardId: (await createFrom(owner)).id };
}

/** Joins `member` to the clipboard, and waits until it's been told. */
async function join(clipboardId: string, member: TestTab): Promise<string> {
  const memberId = await joinAs(api!, clipboardId, member);
  await api!.stores.events.publish(
    topics.clipboardDevice(member.device.id),
    clipboardId,
  );
  await member.clipboard((c) =>
    c.members.some((m) => m.status === Member_Status.JOINED),
  );
  return memberId;
}

const keysFor = (...memberIds: string[]) => ({
  keys: memberIds.map((memberId) => ({ memberId, wrappedKey: KEY })),
});

test('a tab that reconnects gets each clipboard, then its items, oldest first', async () => {
  const { owner, clipboardId } = await owned();
  const first = await addReady(api!, owner, clipboardId);
  const second = (await addItem(owner, clipboardId)).item!.id;
  const again = await tab(owner.device, {
    request: { previousStreamId: owner.id, clipboardIds: [clipboardId] },
  });
  await again.item((i) => i.id === second);
  expect(
    again.events.slice(3).map((e) => {
      const { value } = e.event as { value: { id: string } };
      return [e.event.case, value.id];
    }),
  ).toEqual([
    ['clipboard', clipboardId],
    ['item', first],
    ['item', second],
  ]);
  expect(again.itemViews().map((i) => i.state)).toEqual([
    Item_State.READY,
    Item_State.UPLOADING,
  ]);
});

test('a member gets the owner’s items it holds a key for, when it joins and as keys come', async () => {
  const { owner, clipboardId } = await owned();
  await addReady(api!, owner, clipboardId);
  const itemId = await addReady(api!, owner, clipboardId);
  const member = await tab();
  const memberId = await join(clipboardId, member);
  await owner.items().addItemKeys({
    clipboardId,
    streamId: owner.id,
    memberId,
    keys: [{ itemId, wrappedKey: KEY }],
  });
  const seen = await member.item((i) => i.id === itemId);
  expect(seen.wrappedKey).toEqual(KEY);
  expect(seen.encryptedHeader).toEqual(HEADER);
  expect(seen.readers).toEqual([]);
  const own = await owner.item((i) => i.readers.length === 1);
  expect(own.readers[0]?.memberId).toBe(memberId);
  // The other item, which it holds no key for, was never sent.
  expect(member.itemViews()).toHaveLength(1);

  // The same tab, back on a new stream.
  const again = await tab(member.device, {
    request: { previousStreamId: member.id, clipboardIds: [clipboardId] },
  });
  expect((await again.item((i) => i.id === itemId)).wrappedKey).toEqual(KEY);
  expect(again.itemViews()).toHaveLength(1);
});

test('changes that come faster than STREAM_EVENT_INTERVAL are merged', async () => {
  const { owner, clipboardId } = await owned();
  const itemId = (await addItem(owner, clipboardId)).item!.id;
  await owner.item((i) => i.id === itemId);
  for (const uploadedSize of [2n, 4n, 6n]) {
    await owner
      .items()
      .updateUploadProgress({ itemId, streamId: owner.id, uploadedSize });
  }
  await owner.item((i) => i.uploadedSize === 6n);
  expect(owner.itemViews().map((i) => i.uploadedSize)).toEqual([0n, 6n]);
});

test('a final state comes once, with no header and no key, and only to a tab that had the item', async () => {
  const { owner, clipboardId } = await owned();
  const [reader, other] = [await tab(), await tab()];
  const readerId = await join(clipboardId, reader);
  const otherId = await join(clipboardId, other);
  const itemId = await addReady(api!, owner, clipboardId, keysFor(readerId));
  await reader.item((i) => i.state === Item_State.READY);

  await owner.items().deleteItem({ itemId, streamId: owner.id });
  for (const t of [owner, reader]) {
    const ended = await t.item((i) => i.state === Item_State.DELETED);
    expect(ended).toMatchObject({ id: itemId, clipboardId });
    expect(ended.encryptedHeader).toHaveLength(0);
    expect(ended.wrappedKey).toBeUndefined();
    expect(ended.readers).toEqual([]);
    expect(ended.endedAt).toBeDefined();
  }
  // Told again, as when another instance repeats it: nothing more is sent.
  await api!.stores.events.publish(
    topics.clipboardDevice(reader.device.id),
    `${clipboardId}/${itemId}`,
  );
  const next = (await addItem(owner, clipboardId, keysFor(readerId, otherId)))
    .item!.id;
  for (const t of [reader, other]) {
    await t.item((i) => i.id === next);
  }
  const finals = reader
    .itemViews()
    .filter((i) => i.state === Item_State.DELETED);
  expect(finals).toHaveLength(1);
  expect(other.itemViews().map((i) => i.id)).toEqual([next]);
});

test('a closed clipboard says it all: its items get no event', async () => {
  const { owner, clipboardId } = await owned();
  const itemId = await addReady(api!, owner, clipboardId);
  await owner.item((i) => i.id === itemId && i.state === Item_State.READY);
  const before = owner.itemViews().length;
  await owner.calls().closeClipboard({ id: clipboardId, streamId: owner.id });
  await sleep(QUIET);
  expect(await storedItem(api!, itemId)).toBeUndefined();
  expect(owner.itemViews()).toHaveLength(before);
  expect(owner.ended()).toBe(false);
});

test('a removed member hears no more of the items it had', async () => {
  const { owner, clipboardId } = await owned();
  const member = await tab();
  const memberId = await join(clipboardId, member);
  const sent = await addReady(api!, member, clipboardId, {
    keys: [{ wrappedKey: KEY }],
  });
  const got = await addReady(api!, owner, clipboardId, keysFor(memberId));
  await member.item((i) => i.id === got && i.state === Item_State.READY);

  await owner
    .calls()
    .removeMember({ clipboardId, memberId, streamId: owner.id });
  await member.clipboard((c) =>
    c.members.some((m) => m.status === Member_Status.REMOVED),
  );
  const before = member.itemViews().length;
  for (const itemId of [sent, got]) {
    await owner.items().deleteItem({ itemId, streamId: owner.id });
    await owner.item((i) => i.id === itemId && i.state === Item_State.DELETED);
  }
  await sleep(QUIET);
  expect(member.itemViews()).toHaveLength(before);
  expect(member.ended()).toBe(false);
});

test('only the owner sees who downloads its item, and who has', async () => {
  const { owner, clipboardId } = await owned();
  const [a, b] = [await tab(), await tab()];
  const ids = [await join(clipboardId, a), await join(clipboardId, b)];
  const itemId = await addReady(api!, owner, clipboardId, keysFor(...ids));
  for (const t of [a, b]) {
    await t.item((i) => i.state === Item_State.READY);
  }
  const before = [a.itemViews().length, b.itemViews().length];

  await a.items().getDownloadUrl({ itemId, streamId: a.id });
  const started = await owner.item((i) =>
    i.readers.some((r) => r.downloadingSince !== undefined),
  );
  expect(started.readers.some((r) => r.downloadedAt !== undefined)).toBe(false);
  await a.items().endDownload({ itemId, streamId: a.id, completed: true });
  const seen = await owner.item((i) =>
    i.readers.some((r) => r.downloadedAt !== undefined),
  );
  expect(
    seen.readers.map((r) => [r.memberId, r.downloadedAt !== undefined]),
  ).toEqual([
    [ids[0], true],
    [ids[1], false],
  ]);
  await sleep(QUIET);
  expect([a.itemViews().length, b.itemViews().length]).toEqual(before);
});

test('a member sees when the owner has downloaded what it sent', async () => {
  const { owner, clipboardId } = await owned();
  const [a, b] = [await tab(), await tab()];
  await join(clipboardId, a);
  await join(clipboardId, b);
  const itemId = await addReady(api!, a, clipboardId, {
    keys: [{ wrappedKey: KEY }],
  });
  await owner.item((i) => i.id === itemId);
  await owner
    .items()
    .endDownload({ itemId, streamId: owner.id, completed: true });
  const seen = await a.item((i) =>
    i.readers.some((r) => r.downloadedAt !== undefined),
  );
  expect(seen.readers.map((r) => r.memberId)).toEqual(['']);
  await sleep(QUIET);
  expect(b.itemViews()).toEqual([]);
});

test('after events may have been lost, the stream looks at every item again', async () => {
  const { owner, clipboardId } = await owned();
  const { items, events } = api!.stores;
  const ended = (await addItem(owner, clipboardId)).item!.id;
  await owner.item((i) => i.id === ended);
  // Both written with nobody told.
  const added = itemRecord({ id: newId(), clipboardId, now: Date.now() });
  const room = { live: 10, ever: 10 };
  await items.create(added, room, Date.now() + 60_000);
  await items.end(
    clipboardId,
    ended,
    Item_State.UPLOADING,
    Item_State.CANCELLED,
  );
  await events.publish(topics.clipboardDevice(owner.device.id));
  await owner.item((i) => i.id === added.id);
  await owner.item((i) => i.id === ended && i.state === Item_State.CANCELLED);
});

test('an item that vanished without a final state ends the stream, so the tab starts over', async () => {
  const { owner, clipboardId } = await owned();
  const itemId = (await addItem(owner, clipboardId)).item!.id;
  await owner.item((i) => i.id === itemId);
  await api!.stores.items.drop(clipboardId);
  await api!.stores.events.publish(topics.clipboardDevice(owner.device.id));
  await expect.poll(() => owner.ended(), { timeout: 3000 }).toBe(true);

  const again = await tab(owner.device, {
    request: { previousStreamId: owner.id, clipboardIds: [clipboardId] },
  });
  await again.clipboard((c) => c.id === clipboardId);
  expect(again.itemViews()).toEqual([]);
});
