import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { loadServerConfig } from '@clipboard/config/server';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  Item_State,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { generateCode } from '@clipboard/protocol';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { againEntry } from '../../stores/blobExpiry';
import { topics } from '../../stores/events';
import { clipboardRecord, memberRecord } from '../../testing/clipboardFixtures';
import { memoryStores } from '../../testing/harness';
import { itemRecord } from '../../testing/itemFixtures';
import { presenceRecord } from '../../testing/presenceStoreContract';
import { ClipboardDomain } from './domain';
import { close, newId } from './rules';
import { CloseSweep } from './sweep';

/*
 * The close sweep on fake time (Date only: the sweep's own timer is real).
 */

const T0 = Date.UTC(2026, 11, 1);
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp() {
  const { config } = loadServerConfig({ CLIPBOARD_SWEEP_INTERVAL: '1s' });
  const stores = memoryStores({ presenceTtl: config.presence.ttl });
  const domain = new ClipboardDomain({ ...stores, config });
  return { stores, domain, sweep: new CloseSweep(domain) };
}

/** A clipboard as CreateClipboard would leave it, on u1's account. */
async function seed(
  { stores }: ReturnType<typeof setUp>,
  times: { idleMs: number; maxMs: number },
) {
  const record = clipboardRecord({
    id: newId(),
    now: Date.now(),
    code: generateCode(),
    ...times,
  });
  record.onAccount = true;
  record.ownerUserId = 'u1';
  await stores.codes.claim(record.code, record.id, Date.now() + 100 * MINUTE);
  await stores.indexes.addToAccount(
    'u1',
    record.id,
    Date.now() + times.maxMs,
    null,
  );
  await stores.clipboards.create(record);
  return record;
}

test('closes a clipboard at its idle close time, not before, and tidies after it', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const heard = vi.fn();
  await s.stores.events.subscribe([topics.clipboardUser('u1')], heard);

  vi.setSystemTime(T0 + 10 * MINUTE - 1);
  expect(await s.sweep.pass()).toBe(0);
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);

  const stored = await s.stores.clipboards.get(record.id);
  expect(stored?.record.state).toBe(Clipboard_State.CLOSED);
  expect(stored?.record.closeReason).toBe(Clipboard_CloseReason.IDLE);
  expect((await s.stores.codes.get(record.code))?.clipboardId).toBeUndefined();
  expect(await s.stores.indexes.account('u1')).toEqual([]);
  await vi.waitFor(() =>
    expect(heard).toHaveBeenCalledWith(topics.clipboardUser('u1'), record.id),
  );
  // Done once: the next pass finds nothing.
  expect(await s.sweep.pass()).toBe(0);
});

test('at the maximum lifetime the reason is MAX_LIFETIME', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 10 * MINUTE });
  vi.setSystemTime(T0 + 10 * MINUTE);
  await s.sweep.pass();
  expect((await s.stores.clipboards.get(record.id))?.record.closeReason).toBe(
    Clipboard_CloseReason.MAX_LIFETIME,
  );
});

test('a clipboard extended since is left open', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  await s.stores.clipboards.update(record.id, (c) => {
    c.record.idleExpiresAt = timestampFromMs(T0 + 20 * MINUTE);
  });
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  expect((await s.stores.clipboards.get(record.id))?.record.state).toBe(
    Clipboard_State.OPEN,
  );
});

test('a record that expired leaves the index', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  vi.setSystemTime(T0 + 20 * MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  expect(await s.stores.clipboards.due(Date.now(), 10)).not.toContain(
    record.id,
  );
});

/** An upload in the clipboard, with a blob in storage, as CreateItem leaves it. */
async function addItem(s: ReturnType<typeof setUp>, clipboardId: string) {
  const { items, uploads, blobs, storage } = s.stores;
  const record = itemRecord({ id: newId(), clipboardId, now: Date.now() });
  const size = Number(record.size);
  record.uploadId = await storage.startUpload(record.storageKey, {
    size,
    partSize: Number(record.partSize),
    expiresAt: Date.now() + 1000 * MINUTE,
  });
  await blobs.set([record.storageKey], Date.now() + 1000 * MINUTE);
  await uploads.add({ clipboardId, itemId: record.id }, Date.now());
  const room = { live: 10, ever: 10 };
  await items.create(record, room, Date.now() + 1000 * MINUTE);
  return record;
}

/** Nothing is left of the clipboard's items, its blob but for one more delete later. */
async function expectCleanedUp(
  s: ReturnType<typeof setUp>,
  clipboardId: string,
  storageKey: string,
) {
  const { items, uploads, blobs, storage, clipboards } = s.stores;
  expect(await items.list(clipboardId)).toEqual([]);
  expect(await uploads.due(Date.now(), 10)).toEqual([]);
  expect(await clipboards.due(Date.now() + 1000 * MINUTE, 10)).toEqual([]);
  await vi.waitFor(async () => {
    expect(storage.keys()).toEqual([]);
    expect(await blobs.due(Date.now(), 10)).toEqual([]);
  });
  expect(await blobs.due(Date.now() + 1000 * MINUTE, 10)).toEqual([
    againEntry(storageKey),
  ]);
}

test('closing a clipboard deletes its items and their blobs', async () => {
  const s = setUp();
  const { id } = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const { storageKey } = await addItem(s, id);
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  await expectCleanedUp(s, id, storageKey);
});

test('cleans up after a clipboard that was closed by an instance that then died', async () => {
  const s = setUp();
  const { id } = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const { storageKey } = await addItem(s, id);
  // The closing write alone, with nothing after it.
  await s.stores.clipboards.update(id, (c, now) => {
    close(c, Clipboard_CloseReason.BY_OWNER, now);
  });
  expect(await s.sweep.pass()).toBe(0);
  expect(s.stores.storage.keys()).toEqual([storageKey]);
  vi.setSystemTime(T0 + MINUTE - 1);
  await s.sweep.pass();
  expect(s.stores.storage.keys()).toEqual([storageKey]);
  vi.setSystemTime(T0 + MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  await expectCleanedUp(s, id, storageKey);
});

test('cleans up after a clipboard whose record expired before any sweep ran', async () => {
  const s = setUp();
  const { id } = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const { storageKey } = await addItem(s, id);
  vi.setSystemTime(T0 + 20 * MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  await expectCleanedUp(s, id, storageKey);
});

test('with storage down a clipboard still closes, and its blobs stay due', async () => {
  const s = setUp();
  const { id } = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const { storageKey } = await addItem(s, id);
  s.stores.storage.down(true);
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  expect(await s.stores.items.list(id)).toEqual([]);
  expect(await s.stores.blobs.due(Date.now(), 10)).toEqual([storageKey]);
});

test('started, it sweeps every interval until stopped', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  vi.setSystemTime(T0 + 10 * MINUTE);
  s.sweep.start();
  // The interval is 1 s here, as long as waitFor waits by default.
  await vi.waitFor(
    async () =>
      expect((await s.stores.clipboards.get(record.id))?.record.state).toBe(
        Clipboard_State.CLOSED,
      ),
    { timeout: 3000 },
  );
  await s.sweep.stop();
});

/** An invite for a new device in a clipboard, in the open-invite index as InviteDevice leaves it. */
async function invite(s: ReturnType<typeof setUp>) {
  const record = await seed(s, { idleMs: 60 * MINUTE, maxMs: 120 * MINUTE });
  const member = memberRecord({
    id: newId(),
    clipboardId: record.id,
    now: Date.now(),
    status: Member_Status.INVITED,
  });
  member.via = Member_Via.INVITE;
  member.streamId = '';
  member.keyCommitment = new Uint8Array();
  await s.stores.clipboards.update(record.id, (c) => {
    c.members.push(member);
  });
  const open = {
    clipboardId: record.id,
    memberId: member.id,
    deviceId: member.deviceId,
  };
  await s.stores.invites.add(open, Date.now());
  return { record, member, open };
}

const statusOf = async (s: ReturnType<typeof setUp>, id: string) =>
  (await s.stores.clipboards.get(id))?.members[0]?.status;

test('ends an invite once its device has been offline for 1.5 × PRESENCE_TTL since last seen', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const { record, open } = await invite(s);

  vi.setSystemTime(T0 + 1.5 * ttl - 1);
  await s.sweep.pass();
  expect(await statusOf(s, record.id)).toBe(Member_Status.INVITED);
  vi.setSystemTime(T0 + 1.5 * ttl);
  await s.sweep.pass();
  expect(await statusOf(s, record.id)).toBe(Member_Status.CANCELLED);
  expect(await s.stores.invites.due(Date.now(), 10)).not.toContainEqual(open);
});

test('keeps an invite while its device is online, and confirms it again every PRESENCE_TTL / 2', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const { record, member, open } = await invite(s);
  await s.stores.presence.open(
    presenceRecord({
      streamId: 'kiwi-tab',
      deviceId: member.deviceId,
      ipGroup: '203.0.113.7',
      createdAt: Date.now(),
      ttlMs: ttl,
    }),
    10,
  );

  vi.setSystemTime(T0 + ttl / 2);
  await s.sweep.pass();
  // Seen just now: not due again until PRESENCE_TTL / 2 later.
  expect(await s.stores.invites.due(Date.now() - 1, 10)).toEqual([]);
  // The tab closes; it was last confirmed at T0 + TTL / 2.
  await s.stores.presence.remove('kiwi-tab');
  vi.setSystemTime(T0 + ttl / 2 + 1.5 * ttl - 1);
  await s.sweep.pass();
  expect(await statusOf(s, record.id)).toBe(Member_Status.INVITED);
  vi.setSystemTime(T0 + ttl / 2 + 1.5 * ttl);
  await s.sweep.pass();
  expect(await statusOf(s, record.id)).toBe(Member_Status.CANCELLED);
  expect(await s.stores.invites.due(Date.now(), 10)).not.toContainEqual(open);
});

test('an invite a tab took, or whose clipboard is gone, just leaves the index', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const taken = await invite(s);
  await s.stores.clipboards.update(taken.record.id, (c, now) => {
    const m = c.members[0]!;
    m.status = Member_Status.PENDING;
    m.streamId = 'kiwi-tab';
    m.updatedAt = timestampFromMs(now);
  });
  const orphan = {
    clipboardId: newId(),
    memberId: newId(),
    deviceId: 'gone',
  };
  await s.stores.invites.add(orphan, Date.now());

  vi.setSystemTime(T0 + 1.5 * ttl);
  await s.sweep.pass();
  expect(await statusOf(s, taken.record.id)).toBe(Member_Status.PENDING);
  expect(await s.stores.invites.due(Date.now(), 10)).toEqual([]);
});

/** An upload in a clipboard whose owner tab is open, and that tab's stream. */
async function upload(s: ReturnType<typeof setUp>) {
  const clipboard = await seed(s, { idleMs: 60 * MINUTE, maxMs: 120 * MINUTE });
  const item = await addItem(s, clipboard.id);
  await openOwnerTab(s, clipboard.ownerStreamId);
  return { clipboard, item };
}

const openOwnerTab = (s: ReturnType<typeof setUp>, streamId: string) =>
  s.stores.presence.open(
    presenceRecord({
      streamId,
      deviceId: 'owner-device',
      ipGroup: '203.0.113.7',
      createdAt: Date.now(),
      ttlMs: s.domain.presenceTtl,
    }),
    10,
  );

const uploadState = async (
  s: ReturnType<typeof setUp>,
  clipboardId: string,
  itemId: string,
) =>
  (
    (await s.stores.items.get(clipboardId, itemId)) ??
    (await s.stores.items.ended(clipboardId, [itemId])).get(itemId)
  )?.state;

test('keeps an upload while its tab is online, and fails it once that tab is offline for 1.5 × PRESENCE_TTL', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const { clipboard, item } = await upload(s);
  const state = () => uploadState(s, clipboard.id, item.id);

  vi.setSystemTime(T0 + ttl / 2);
  await s.sweep.pass();
  // Seen just now: not due again until PRESENCE_TTL / 2 later.
  expect(await s.stores.uploads.due(Date.now() - 1, 10)).toEqual([]);
  await s.stores.presence.remove(clipboard.ownerStreamId);
  vi.setSystemTime(T0 + ttl / 2 + 1.5 * ttl - 1);
  expect(await s.sweep.expireUploads()).toBe(0);
  expect(await state()).toBe(Item_State.UPLOADING);
  vi.setSystemTime(T0 + ttl / 2 + 1.5 * ttl);
  expect(await s.sweep.expireUploads()).toBe(1);
  expect(await state()).toBe(Item_State.FAILED);
  expect(await s.stores.uploads.due(Date.now(), 10)).toEqual([]);
  await vi.waitFor(() => expect(s.stores.storage.keys()).toEqual([]));
});

test('an upload whose tab came back on a new stream goes on', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const { clipboard, item } = await upload(s);
  await s.stores.presence.remove(clipboard.ownerStreamId);
  vi.setSystemTime(T0 + 1.5 * ttl);
  await openOwnerTab(s, 'owner-tab-again');
  await s.stores.clipboards.update(clipboard.id, (c) => {
    c.record.ownerStreamId = 'owner-tab-again';
  });
  expect(await s.sweep.expireUploads()).toBe(0);
  expect(await uploadState(s, clipboard.id, item.id)).toBe(
    Item_State.UPLOADING,
  );
});

test('confirms more uploads than one batch holds in a single pass', async () => {
  const s = setUp();
  const { clipboard } = await upload(s);
  const now = Date.now();
  for (let i = 0; i < 150; i++) {
    const record = itemRecord({ id: newId(), clipboardId: clipboard.id, now });
    await s.stores.items.create(record, { live: 500, ever: 500 }, now * 2);
    await s.stores.uploads.add(
      { clipboardId: clipboard.id, itemId: record.id },
      now,
    );
  }
  vi.setSystemTime(T0 + s.domain.presenceTtl / 2);
  expect(await s.sweep.expireUploads()).toBe(0);
  expect(await s.stores.uploads.due(Date.now() - 1, 500)).toEqual([]);
});

test('uploads whose tabs are gone don’t keep the others from being confirmed', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const gone = await seed(s, { idleMs: 60 * MINUTE, maxMs: 120 * MINUTE });
  await s.stores.clipboards.update(gone.id, (c) => {
    c.record.ownerStreamId = 'gone';
  });
  for (let i = 0; i < 250; i++) {
    const record = itemRecord({ id: newId(), clipboardId: gone.id, now: T0 });
    await s.stores.items.create(record, { live: 500, ever: 500 }, T0 * 2);
    await s.stores.uploads.add({ clipboardId: gone.id, itemId: record.id }, T0);
  }
  vi.setSystemTime(T0 + 1);
  const { clipboard, item } = await upload(s);
  vi.setSystemTime(T0 + 1 + ttl / 2);
  expect(await s.sweep.expireUploads()).toBe(0);
  const due = await s.stores.uploads.due(Date.now() - 1, 500);
  expect(due).toHaveLength(250);
  expect(due.map((u) => u.itemId)).not.toContain(item.id);

  // Its tab reconnects just as the others are due to fail.
  await s.stores.presence.remove(clipboard.ownerStreamId);
  vi.setSystemTime(T0 + 1.5 * ttl);
  expect(await s.sweep.expireUploads()).toBe(250);
  expect(await uploadState(s, clipboard.id, item.id)).toBe(
    Item_State.UPLOADING,
  );
});

test('an entry with no upload behind it just leaves the open-upload index', async () => {
  const s = setUp();
  const ttl = s.domain.presenceTtl;
  const { clipboard, item } = await upload(s);
  await s.stores.items.update(clipboard.id, item.id, (r) => {
    r.state = Item_State.READY;
  });
  // CreateItem died before it wrote the item, and a clipboard nobody knows.
  for (const clipboardId of [clipboard.id, newId()]) {
    await s.stores.uploads.add({ clipboardId, itemId: newId() }, Date.now());
  }
  await s.stores.presence.remove(clipboard.ownerStreamId);
  vi.setSystemTime(T0 + 1.5 * ttl);
  expect(await s.sweep.expireUploads()).toBe(0);
  expect(await s.stores.uploads.due(Date.now(), 10)).toEqual([]);
  expect(await uploadState(s, clipboard.id, item.id)).toBe(Item_State.READY);
});
