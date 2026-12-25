import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { ITEM_UPLOAD_URL_TTL } from '@clipboard/config';
import {
  AccessError_Reason,
  ClipboardError_Reason,
  Item_Kind,
  Item_State,
  ItemError_Reason,
  Member_Status,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { Code } from '@connectrpc/connect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { blobOf } from '../../stores/blobExpiry';
import { topics } from '../../stores/events';
import { newDevice, type TestDevice } from '../../testing/callers';
import {
  createFrom,
  openTab,
  refusal,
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
  putParts,
  storedItem,
} from '../../testing/itemCalls';

let api: ServicesApi;
const tabs: TestTab[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const tab of tabs.splice(0)) {
    await tab.close();
  }
  await api.close();
});

const MINUTE = 60_000;
/** The default ITEM_PART_SIZE is above the smallest one, which tests use. */
const MIB = 1024 * 1024;
const PART = 5 * MIB;
const { UPLOADING, READY, CANCELLED, FAILED, DELETED } = Item_State;

async function tab(options: TabOptions = {}, device?: TestDevice) {
  const opened = await openTab(api, device ?? (await newDevice()), options);
  tabs.push(opened);
  return opened;
}

/** A clipboard with its owner tab and one joined member, on two networks. */
async function setUp(
  env: Record<string, string> = {},
  options: { owner?: TabOptions; member?: TabOptions } = {},
) {
  api = await startServicesApi({ env: { ITEM_PART_SIZE: '5MB', ...env } });
  const owner = await tab({ ip: '203.0.113.7', ...options.owner });
  const { id } = await createFrom(owner);
  const member = await tab({ ip: '198.51.100.4', ...options.member });
  const memberId = await joinAs(api, id, member);
  return { owner, member, memberId, id };
}
type SetUp = Awaited<ReturnType<typeof setUp>>;

const forMember = (memberId: string, wrappedKey = KEY) => ({
  keys: [{ memberId, wrappedKey }],
});
const forOwner = { keys: [{ wrappedKey: KEY }] };
const call = (t: TestTab, itemId: string) => ({ itemId, streamId: t.id });
const ended = (t: TestTab, itemId: string, completed: boolean) => ({
  ...call(t, itemId),
  completed,
});

/** Changes the clipboard as another call would, right before `method` of the item store runs. */
function justBefore(
  method: 'create' | 'update' | 'end',
  act: () => Promise<unknown>,
) {
  const { items } = api.stores;
  const real = items[method].bind(items) as (...args: never[]) => unknown;
  vi.spyOn(items, method).mockImplementationOnce((async (...args: never[]) => {
    await act();
    return real(...args);
  }) as never);
}

const storageEmpty = () =>
  vi.waitFor(() => expect(api.stores.storage.keys()).toEqual([]));

/** Every item message the devices hear from now on, as `device: message`. */
async function listen(...heardBy: TestTab[]) {
  const heard: string[] = [];
  await api.stores.events.subscribe(
    heardBy.map((t) => topics.clipboardDevice(t.device.id)),
    (topic, message) => {
      if (message.includes('/')) {
        const of = heardBy.findIndex(
          (t) => topics.clipboardDevice(t.device.id) === topic,
        );
        heard.push(`${of}: ${message}`);
      }
    },
  );
  return heard;
}

describe('CreateItem', () => {
  test('the owner adds an item: its view, its parts, its record, and who hears', async () => {
    const { owner, member, memberId, id } = await setUp();
    const other = await tab();
    await joinAs(api, id, other);
    const heard = await listen(owner, member, other);
    const before = Date.now();
    const created = await addItem(owner, id, {
      size: BigInt(PART + 1),
      ...forMember(memberId),
    });
    const item = created.item!;
    expect(item).toMatchObject({
      clipboardId: id,
      kind: Item_Kind.FILE,
      size: BigInt(PART + 1),
      state: UPLOADING,
      uploadedSize: 0n,
      wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
    });
    expect(item.memberId).toBeUndefined();
    expect(item.wrappedKey).toBeUndefined();
    expect(item.encryptedHeader).toEqual(HEADER);
    expect(item.readers.map((r) => r.memberId)).toEqual([memberId]);
    expect(created.partSize).toBe(BigInt(PART));
    expect(created.partCount).toBe(2);
    expect(created.uploadUrls.map((u) => u.part)).toEqual([1, 2]);
    const expiresAt = timestampMs(created.uploadUrls[0]!.expiresAt!);
    expect(expiresAt).toBeGreaterThanOrEqual(before + ITEM_UPLOAD_URL_TTL);
    putParts(api, created, created.uploadUrls);

    const record = (await storedItem(api, item.id))!;
    expect(record.storageKey).toBe(`clipboards/${id}/${item.id}`);
    expect(record.streamId).toBe(owner.id);
    expect(record.publicIp).toBe('203.0.113.7');
    const deadline = timestampMs(record.blobExpiresAt!);
    expect(deadline - timestampMs(record.createdAt!)).toBe(
      (24 * 60 + 20) * MINUTE,
    );
    const { blobs, uploads } = api.stores;
    expect(await blobs.due(deadline - 1, 10)).toEqual([]);
    expect(await blobs.due(deadline, 10)).toEqual([record.storageKey]);
    expect(await uploads.due(Date.now(), 10)).toEqual([
      { clipboardId: id, itemId: item.id },
    ]);
    // The member without a key doesn't hear.
    await vi.waitFor(() =>
      expect([...heard].sort()).toEqual([
        `0: ${id}/${item.id}`,
        `1: ${id}/${item.id}`,
      ]),
    );
  });

  test('a member adds an item for the owner; other members don’t hear', async () => {
    const { owner, member, memberId, id } = await setUp();
    const other = await tab();
    await joinAs(api, id, other);
    const heard = await listen(owner, member, other);
    const { item } = await addItem(member, id, forOwner);
    expect(item!.memberId).toBe(memberId);
    // The owner, who hasn't downloaded it.
    expect(item!.readers).toHaveLength(1);
    expect(item!.readers[0]).toMatchObject({ memberId: '' });
    expect(item!.readers[0]!.downloadedAt).toBeUndefined();
    await vi.waitFor(() =>
      expect([...heard].sort()).toEqual([
        `0: ${id}/${item!.id}`,
        `1: ${id}/${item!.id}`,
      ]),
    );
  });

  test('is activity: the idle close moves', async () => {
    const { owner, id } = await setUp();
    const soon = Date.now() + MINUTE;
    await api.stores.clipboards.update(id, (c) => {
      c.record.idleExpiresAt = timestampFromMs(soon);
    });
    await addItem(owner, id);
    const moved = await owner.clipboard(
      (c) => timestampMs(c.idleExpiresAt!) > soon + 8 * MINUTE,
    );
    expect(moved.id).toBe(id);
  });

  test('gives URLs for the first 100 parts at most', async () => {
    const { owner, id } = await setUp();
    const created = await addItem(owner, id, { size: BigInt(100 * PART + 7) });
    expect(created.partCount).toBe(101);
    expect(created.uploadUrls.map((u) => u.part)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1),
    );
    const more = await owner.items().getUploadUrls({
      ...call(owner, created.item!.id),
      firstPart: 101,
      count: 100,
    });
    expect(more.uploadUrls.map((u) => u.part)).toEqual([101]);
    putParts(api, created, more.uploadUrls);
  });

  test('refuses a malformed item, and keeps nothing of it', async () => {
    const { owner, member, memberId, id } = await setUp();
    const waiting = await tab();
    const waitingId = await joinAs(api, id, waiting, Member_Status.PENDING);
    const byOwner = [
      { size: 0n },
      { kind: Item_Kind.UNKNOWN },
      { kind: 99 as Item_Kind },
      { wrapAlgorithm: WrapAlgorithm.UNKNOWN },
      { encryptedHeader: new Uint8Array() },
      { encryptedHeader: new Uint8Array(8 * 1024 + 1) },
      { keys: [{ wrappedKey: KEY }] },
      { keys: [...forMember(memberId).keys, ...forMember(memberId).keys] },
      forMember(memberId, new Uint8Array(129)),
      forMember(memberId, new Uint8Array()),
      forMember(waitingId),
      forMember('a'.repeat(26)),
    ];
    const byMember = [
      { keys: [] },
      forMember(memberId),
      { keys: [...forOwner.keys, ...forOwner.keys] },
    ];
    for (const init of byOwner) {
      const { code } = await refusal(addItem(owner, id, init));
      expect(code, JSON.stringify(Object.keys(init))).toBe(
        Code.InvalidArgument,
      );
    }
    for (const init of byMember) {
      const { code } = await refusal(addItem(member, id, init));
      expect(code).toBe(Code.InvalidArgument);
    }
    expect(api.stores.storage.keys()).toEqual([]);
    expect(await api.stores.items.counts(id, undefined)).toEqual({
      live: 0,
      ever: 0,
    });
  });

  test('only the owner tab and joined members may add, to an open clipboard', async () => {
    const { owner, member, id } = await setUp();
    const stranger = await tab();
    const waiting = await tab();
    await joinAs(api, id, waiting, Member_Status.PENDING);
    const sameDevice = await tab({}, owner.device);
    for (const t of [stranger, waiting, sameDevice]) {
      expect((await refusal(addItem(t, id))).code).toBe(Code.PermissionDenied);
    }
    const unknown = 'a'.repeat(26);
    expect((await refusal(addItem(owner, unknown))).code).toBe(Code.NotFound);
    expect(
      (await refusal(addItem(owner, id, { streamId: member.id }))).code,
    ).toBe(Code.NotFound);
    await owner.calls().closeClipboard({ id, streamId: owner.id });
    expect(await refusal(addItem(owner, id))).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
  });

  test('a member can’t add once the owner is gone, nor the owner that left', async () => {
    const { owner, member, id } = await setUp();
    await owner
      .calls()
      .leaveClipboards({ clipboardIds: [id], streamId: owner.id });
    expect(await refusal(addItem(member, id, forOwner))).toMatchObject({
      code: Code.FailedPrecondition,
      item: ItemError_Reason.OWNER_GONE,
    });
    expect((await refusal(addItem(owner, id))).code).toBe(
      Code.PermissionDenied,
    );
  });

  test('the size limit is the uploader’s tier’s, however large the size', async () => {
    const { owner, member, id } = await setUp(
      {
        LIMIT_ANONYMOUS_MAX_ITEM_SIZE: '10MB',
        LIMIT_FREE_MAX_ITEM_SIZE: '20MB',
      },
      { owner: { user: 'u1' } },
    );
    const tooLarge = {
      code: Code.ResourceExhausted,
      item: ItemError_Reason.TOO_LARGE,
    };
    const size = BigInt(10 * MIB + 1);
    await addItem(owner, id, { size });
    expect(
      await refusal(addItem(member, id, { size, ...forOwner })),
    ).toMatchObject(tooLarge);
    await addItem(member, id, { size: size - 1n, ...forOwner });
    for (const huge of [BigInt(20 * MIB + 1), 2n ** 60n, 2n ** 64n - 1n]) {
      expect(await refusal(addItem(owner, id, { size: huge }))).toMatchObject(
        tooLarge,
      );
    }
  });

  test('both item limits count per uploader', async () => {
    const { owner, member, id } = await setUp({
      CLIPBOARD_MAX_ITEMS: '2',
      CLIPBOARD_MAX_UPLOADED_ITEMS: '3',
    });
    const limit = {
      code: Code.ResourceExhausted,
      item: ItemError_Reason.ITEM_LIMIT,
    };
    const first = await addItem(owner, id);
    await addItem(owner, id);
    expect(await refusal(addItem(owner, id))).toMatchObject(limit);
    await addItem(member, id, forOwner);
    // A cancelled item frees its place, but counts as added.
    await owner.items().cancelItem(call(owner, first.item!.id));
    const third = await addItem(owner, id);
    await owner.items().cancelItem(call(owner, third.item!.id));
    expect(await refusal(addItem(owner, id))).toMatchObject(limit);
  });

  test('two at once never go over a limit, and the refused one leaves nothing', async () => {
    const { owner, id } = await setUp({ CLIPBOARD_MAX_ITEMS: '1' });
    const calls = await Promise.all([
      refusal(addItem(owner, id)),
      refusal(addItem(owner, id)),
    ]);
    expect(calls.map((c) => c.item ?? 0).sort()).toEqual([
      0,
      ItemError_Reason.ITEM_LIMIT,
    ]);
    await vi.waitFor(() => expect(api.stores.storage.keys()).toHaveLength(1));
    expect(await api.stores.uploads.due(Date.now(), 10)).toHaveLength(1);
  });

  test('anonymous bytes count per network, and only for calls that pass the rest', async () => {
    const { owner, member, id } = await setUp(
      {
        RATE_LIMIT_UPLOAD_BYTES_PER_IP: '1KB/1h',
        LIMIT_ANONYMOUS_MAX_ITEM_SIZE: '2KB',
      },
      { member: { ip: '203.0.113.7' } },
    );
    const busy = { code: Code.ResourceExhausted, item: undefined };
    await refusal(addItem(owner, id, { size: 3000n }));
    await refusal(addItem(owner, id, { size: 1000n, kind: Item_Kind.UNKNOWN }));
    await addItem(owner, id, { size: 1000n });
    // The same network, whoever it is.
    expect(
      await refusal(addItem(member, id, { size: 25n, ...forOwner })),
    ).toMatchObject(busy);
    await addItem(member, id, { size: 24n, ...forOwner });
    expect(api.stores.storage.keys()).toHaveLength(2);
  });

  test('a signed-in uploader’s bytes count for its account instead', async () => {
    const { owner, id } = await setUp(
      {
        RATE_LIMIT_UPLOAD_BYTES_PER_IP: '10/1h',
        RATE_LIMIT_UPLOAD_BYTES_PER_USER: '1KB/1h',
      },
      { owner: { user: 'u1' } },
    );
    await addItem(owner, id, { size: 1024n });
    expect(await refusal(addItem(owner, id, { size: 1n }))).toMatchObject({
      code: Code.ResourceExhausted,
      item: undefined,
    });
  });

  test('with ANONYMOUS_CREATE_DISABLED only signed-in callers add', async () => {
    const { owner, member, id } = await setUp(
      { ANONYMOUS_CREATE_DISABLED: 'true' },
      { owner: { user: 'u1' } },
    );
    await addItem(owner, id);
    expect(await refusal(addItem(member, id, forOwner))).toMatchObject({
      code: Code.PermissionDenied,
      access: AccessError_Reason.LOGIN_REQUIRED,
    });
  });

  test('a clipboard that closes meanwhile keeps no item and no blob', async () => {
    const { owner, id } = await setUp();
    justBefore('create', () =>
      owner.calls().closeClipboard({ id, streamId: owner.id }),
    );
    expect(await refusal(addItem(owner, id))).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
    expect(await api.stores.items.list(id)).toEqual([]);
    expect(await api.stores.uploads.due(Date.now(), 10)).toEqual([]);
    await storageEmpty();
  });

  test('a member removed meanwhile adds nothing', async () => {
    const { owner, member, memberId, id } = await setUp();
    justBefore('create', () =>
      owner
        .calls()
        .removeMember({ clipboardId: id, memberId, streamId: owner.id }),
    );
    expect((await refusal(addItem(member, id, forOwner))).code).toBe(
      Code.PermissionDenied,
    );
    expect(await api.stores.items.list(id)).toEqual([]);
    await storageEmpty();
  });

  test('a key for a member who left meanwhile is dropped', async () => {
    const { owner, member, memberId, id } = await setUp();
    justBefore('create', () =>
      member
        .calls()
        .leaveClipboards({ clipboardIds: [id], streamId: member.id }),
    );
    const { item } = await addItem(owner, id, forMember(memberId));
    expect(item!.readers).toEqual([]);
    expect((await storedItem(api, item!.id))!.readers).toEqual([]);
  });

  test('a tab that reconnects meanwhile keeps the item', async () => {
    const { owner, id } = await setUp();
    justBefore('create', () =>
      api.stores.clipboards.update(id, (c) => {
        c.record.ownerStreamId = 'b'.repeat(26);
      }),
    );
    const { item } = await addItem(owner, id);
    expect((await storedItem(api, item!.id))?.state).toBe(UPLOADING);
  });

  test('with storage down it fails, and the blob it may have left is due', async () => {
    const { owner, id } = await setUp();
    api.stores.storage.down(true);
    expect((await refusal(addItem(owner, id))).code).toBe(Code.Unavailable);
    expect(await api.stores.items.list(id)).toEqual([]);
    expect(await api.stores.blobs.due(Date.now(), 10)).toHaveLength(1);
    expect(await api.stores.uploads.due(Date.now(), 10)).toEqual([]);
  });
});

describe('GetUploadUrls', () => {
  test('signs the parts asked for, for the uploader while it uploads', async () => {
    const { owner, member, memberId, id } = await setUp();
    const created = await addItem(owner, id, {
      size: BigInt(2 * PART + 1),
      ...forMember(memberId),
    });
    const itemId = created.item!.id;
    const ask = (t: TestTab, firstPart: number, count: number) =>
      t.items().getUploadUrls({ ...call(t, itemId), firstPart, count });
    const { uploadUrls } = await ask(owner, 2, 1);
    expect(uploadUrls.map((u) => u.part)).toEqual([2]);
    expect((await ask(owner, 2, 100)).uploadUrls).toHaveLength(2);
    for (const [first, count] of [
      [0, 1],
      [4, 1],
      [1, 0],
      [1, 101],
    ] as const) {
      expect((await refusal(ask(owner, first, count))).code).toBe(
        Code.InvalidArgument,
      );
    }
    expect((await refusal(ask(member, 1, 1))).code).toBe(Code.PermissionDenied);
    putParts(api, created, created.uploadUrls);
    await owner.items().completeItem(call(owner, itemId));
    expect((await refusal(ask(owner, 1, 1))).code).toBe(
      Code.FailedPrecondition,
    );
  });
});

describe('UpdateUploadProgress', () => {
  const report = (t: TestTab, itemId: string, uploadedSize: bigint) =>
    t.items().updateUploadProgress({ ...call(t, itemId), uploadedSize });

  test('stores the uploader’s number, up to the size', async () => {
    const { owner, member, memberId, id } = await setUp();
    const { item } = await addItem(owner, id, forMember(memberId));
    await report(owner, item!.id, 10n);
    expect((await storedItem(api, item!.id))!.uploadedSize).toBe(10n);
    expect((await refusal(report(owner, item!.id, 11n))).code).toBe(
      Code.InvalidArgument,
    );
    expect((await refusal(report(member, item!.id, 1n))).code).toBe(
      Code.PermissionDenied,
    );
    const ready = await addReady(api, owner, id);
    expect((await refusal(report(owner, ready, 1n))).code).toBe(
      Code.FailedPrecondition,
    );
  });

  test('is activity, but writes the clipboard only when that moves its close enough', async () => {
    const { owner, id } = await setUp();
    const { item } = await addItem(owner, id);
    const { clipboards } = api.stores;
    const write = vi.spyOn(clipboards, 'update');
    await report(owner, item!.id, 1n);
    await report(owner, item!.id, 2n);
    expect(write).not.toHaveBeenCalled();
    const soon = Date.now() + MINUTE;
    await clipboards.update(id, (c) => {
      c.record.idleExpiresAt = timestampFromMs(soon);
    });
    await report(owner, item!.id, 3n);
    const { record } = (await clipboards.get(id))!;
    expect(timestampMs(record.idleExpiresAt!)).toBeGreaterThan(
      soon + 8 * MINUTE,
    );
  });
});

describe('CompleteItem', () => {
  test('joins the parts: the item is ready, and its readers hear', async () => {
    const { owner, member, memberId, id } = await setUp();
    const created = await addItem(owner, id, {
      size: BigInt(PART + 3),
      ...forMember(memberId),
    });
    putParts(api, created, created.uploadUrls);
    const heard = await listen(owner, member);
    const itemId = created.item!.id;
    const item = await owner.items().completeItem(call(owner, itemId));
    expect(item.state).toBe(READY);
    expect(item.uploadedSize).toBe(item.size);
    expect(item.readyAt).toBeDefined();
    expect((await storedItem(api, itemId))!.uploadId).toBe('');
    expect(await api.stores.uploads.due(Date.now(), 10)).toEqual([]);
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    // Again, it's the same item.
    expect(await owner.items().completeItem(call(owner, itemId))).toEqual(item);
  });

  test('names every missing part, and completes once they’re sent', async () => {
    const { owner, id } = await setUp();
    const created = await addItem(owner, id, { size: BigInt(2 * PART + 1) });
    const complete = () =>
      owner.items().completeItem(call(owner, created.item!.id));
    const incomplete = {
      code: Code.FailedPrecondition,
      item: ItemError_Reason.UPLOAD_INCOMPLETE,
    };
    expect(await refusal(complete())).toMatchObject({
      ...incomplete,
      missingParts: [1, 2, 3],
    });
    putParts(api, created, [created.uploadUrls[1]!]);
    expect(await refusal(complete())).toMatchObject({
      ...incomplete,
      missingParts: [1, 3],
    });
    putParts(api, created, [created.uploadUrls[0]!, created.uploadUrls[2]!]);
    expect((await complete()).state).toBe(READY);
  });

  test('a part of another size is missing; more bytes than the size fail the item', async () => {
    const { owner, id } = await setUp();
    const { storage } = api.stores;
    const created = await addItem(owner, id, { size: BigInt(PART + 10) });
    const itemId = created.item!.id;
    // Storage that didn't enforce the signed sizes.
    const list = vi.spyOn(storage, 'listParts');
    const part = (n: number, size: number) => ({ part: n, size, tag: '' });
    list.mockResolvedValueOnce([part(1, PART - 1), part(2, 10)]);
    const complete = () => owner.items().completeItem(call(owner, itemId));
    expect(await refusal(complete())).toMatchObject({ missingParts: [1] });
    list.mockResolvedValueOnce([part(1, PART), part(2, 11)]);
    expect(await refusal(complete())).toMatchObject({
      code: Code.FailedPrecondition,
      item: undefined,
    });
    const ended = await api.stores.items.ended(id, [itemId]);
    expect(ended.get(itemId)?.state).toBe(FAILED);
    await storageEmpty();
  });

  test('an upload storage joined already becomes ready; one it lost fails', async () => {
    const { owner, id } = await setUp();
    const { storage } = api.stores;
    const created = await addItem(owner, id);
    putParts(api, created, created.uploadUrls);
    // Storage joined it, but the answer got lost.
    const real = storage.completeUpload.bind(storage);
    vi.spyOn(storage, 'completeUpload').mockImplementationOnce(
      async (upload, parts) => {
        await real(upload, parts);
        throw new Error('connection reset');
      },
    );
    const complete = (itemId: string) =>
      owner.items().completeItem(call(owner, itemId));
    expect((await refusal(complete(created.item!.id))).code).toBe(
      Code.Unavailable,
    );
    expect((await complete(created.item!.id)).state).toBe(READY);

    const lost = await addItem(owner, id);
    await storage.remove(`clipboards/${id}/${lost.item!.id}`);
    expect((await refusal(complete(lost.item!.id))).code).toBe(
      Code.FailedPrecondition,
    );
    expect((await refusal(complete(lost.item!.id))).code).toBe(Code.NotFound);
  });

  /** Holds storage's join until released. */
  function slowJoin() {
    const { storage } = api.stores;
    const real = storage.completeUpload.bind(storage);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const joins = vi
      .spyOn(storage, 'completeUpload')
      .mockImplementation(async (upload, parts) => {
        await released;
        await real(upload, parts);
      });
    return { joins, release };
  }

  test('a second call waits for the first, and both get the item', async () => {
    const { owner, id } = await setUp({ PRESENCE_TTL: '6s' });
    const created = await addItem(owner, id);
    putParts(api, created, created.uploadUrls);
    const { joins, release } = slowJoin();
    const complete = () =>
      owner.items().completeItem(call(owner, created.item!.id));
    const calls = Promise.all([complete(), complete()]);
    await vi.waitFor(() => expect(joins).toHaveBeenCalled());
    release();
    expect((await calls).map((i) => i.state)).toEqual([READY, READY]);
    expect(joins).toHaveBeenCalledTimes(1);
  });

  test('when the instance joining it died, a waiting call takes over', async () => {
    const { owner, id } = await setUp({ PRESENCE_TTL: '6s' });
    const created = await addItem(owner, id);
    putParts(api, created, created.uploadUrls);
    await api.stores.items.takeJoin(created.item!.id, 300);
    const item = await owner
      .items()
      .completeItem(call(owner, created.item!.id));
    expect(item.state).toBe(READY);
  });

  test('a join longer than its lock keeps it', async () => {
    const { owner, id } = await setUp({ PRESENCE_TTL: '2s' });
    const { items } = api.stores;
    const created = await addItem(owner, id);
    const itemId = created.item!.id;
    putParts(api, created, created.uploadUrls);
    const { joins, release } = slowJoin();
    const kept = vi.spyOn(items, 'keepJoin');
    // The connection may end first, with nothing moving on it for that long.
    const done = owner
      .items()
      .completeItem(call(owner, itemId))
      .catch(() => undefined);
    await vi.waitFor(() => expect(kept).toHaveBeenCalledTimes(3), {
      timeout: 5000,
    });
    expect(await items.takeJoin(itemId, 1)).toBeUndefined();
    release();
    await done;
    await vi.waitFor(async () =>
      expect((await items.get(id, itemId))?.state).toBe(READY),
    );
    expect(joins).toHaveBeenCalledTimes(1);
  });

  test('a ready item is told to everyone, whatever fails after it', async () => {
    const { owner, member, memberId, id } = await setUp();
    const created = await addItem(owner, id, forMember(memberId));
    const itemId = created.item!.id;
    putParts(api, created, created.uploadUrls);
    const heard = await listen(owner, member);
    const down = () => Promise.reject(new Error('redis down'));
    vi.spyOn(api.stores.uploads, 'remove').mockImplementationOnce(down);
    vi.spyOn(api.stores.items, 'endJoin').mockImplementationOnce(down);
    const item = await owner.items().completeItem(call(owner, itemId));
    expect(item.state).toBe(READY);
    await vi.waitFor(() => expect(heard).toHaveLength(2));
  });

  test.each([
    [
      'cancelled',
      ({ member }: SetUp, itemId: string) =>
        member.items().cancelItem(call(member, itemId)),
      { code: Code.NotFound },
      'remove',
    ],
    [
      'whose member is removed',
      ({ owner, memberId, id }: SetUp) =>
        owner
          .calls()
          .removeMember({ clipboardId: id, memberId, streamId: owner.id }),
      { code: Code.NotFound },
      'remove',
    ],
    [
      'whose clipboard closes',
      ({ owner, id }: SetUp) =>
        owner.calls().closeClipboard({ id, streamId: owner.id }),
      {
        code: Code.FailedPrecondition,
        reason: ClipboardError_Reason.CLOSED,
      },
      'removePrefix',
    ],
  ] as const)(
    'an upload %s during the join leaves no blob',
    async (_, act, refused, early) => {
      const s = await setUp();
      const created = await addItem(s.member, s.id, forOwner);
      putParts(api, created, created.uploadUrls);
      const { joins, release } = slowJoin();
      const itemId = created.item!.id;
      const done = refusal(
        s.member.items().completeItem(call(s.member, itemId)),
      );
      await vi.waitFor(() => expect(joins).toHaveBeenCalled());
      // The delete comes while the join is under way and finds nothing yet:
      // the blob lands after it.
      vi.spyOn(api.stores.storage, early).mockResolvedValueOnce(undefined);
      await act(s, itemId);
      release();
      expect(await done).toMatchObject(refused);
      await storageEmpty();
    },
  );
});

describe('CancelItem and DeleteItem', () => {
  test('cancelling ends an upload: the final state, the blob gone, everyone hears', async () => {
    const { owner, member, memberId, id } = await setUp();
    const { item } = await addItem(owner, id, forMember(memberId));
    const heard = await listen(owner, member);
    expect(
      (await refusal(member.items().cancelItem(call(member, item!.id)))).code,
    ).toBe(Code.PermissionDenied);
    const ended = await owner.items().cancelItem(call(owner, item!.id));
    expect(ended.state).toBe(CANCELLED);
    expect(ended.endedAt).toBeDefined();
    expect(ended.encryptedHeader).toHaveLength(0);
    await storageEmpty();
    await vi.waitFor(() => expect(heard).toHaveLength(2));
    expect(
      (await refusal(owner.items().cancelItem(call(owner, item!.id)))).code,
    ).toBe(Code.NotFound);
    expect(await api.stores.uploads.due(Date.now(), 10)).toEqual([]);
    // Deleted once more when no upload URL for it is valid any more.
    const { blobs } = api.stores;
    await vi.waitFor(async () =>
      expect(await blobs.due(Date.now(), 10)).toEqual([]),
    );
    expect(await blobs.due(Date.now() + 14 * MINUTE, 10)).toEqual([]);
    expect(await blobs.due(Date.now() + 16 * MINUTE, 10)).toHaveLength(1);
  });

  test("the second delete doesn't wait for the first", async () => {
    const { owner, id } = await setUp();
    const cancelled = (await addItem(owner, id)).item!.id;
    const closed = (await addItem(owner, id)).item!.id;
    const { blobs, storage } = api.stores;
    storage.down(true);
    await owner.items().cancelItem(call(owner, cancelled));
    await owner.calls().closeClipboard({ id, streamId: owner.id });
    const keys = [cancelled, closed].map((i) => `clipboards/${id}/${i}`);
    const due = async (at: number) => (await blobs.due(at, 10)).map(blobOf);
    expect((await due(Date.now())).sort()).toEqual([...keys].sort());
    expect((await due(Date.now() + 16 * MINUTE)).sort()).toEqual(
      [...keys, ...keys].sort(),
    );
  });

  test("someone who isn't in the clipboard can't tell whether an item ended", async () => {
    const { owner, member, memberId, id } = await setUp();
    const live = await addReady(api, owner, id, forMember(memberId));
    const ended = await addReady(api, owner, id, forMember(memberId));
    await owner.items().deleteItem(call(owner, ended));
    await owner
      .calls()
      .removeMember({ clipboardId: id, memberId, streamId: owner.id });
    const ask = (itemId: string) =>
      refusal(member.items().getDownloadUrl(call(member, itemId)));
    expect(await ask(live)).toMatchObject({ code: Code.PermissionDenied });
    expect(await ask(ended)).toEqual(await ask(live));
  });

  test('deleting ends a ready item, by its uploader or the owner', async () => {
    const { owner, member, memberId, id } = await setUp();
    const owners = await addReady(api, owner, id, forMember(memberId));
    const first = await addReady(api, member, id, forOwner);
    const second = await addReady(api, member, id, forOwner);
    const remove = (t: TestTab, itemId: string) =>
      t.items().deleteItem(call(t, itemId));
    expect((await refusal(remove(member, owners))).code).toBe(
      Code.PermissionDenied,
    );
    expect((await remove(member, first)).state).toBe(DELETED);
    expect((await remove(owner, second)).state).toBe(DELETED);
    expect((await remove(owner, owners)).state).toBe(DELETED);
    await storageEmpty();
    expect((await refusal(remove(owner, owners))).code).toBe(Code.NotFound);
    const { blobs } = api.stores;
    await vi.waitFor(async () =>
      expect(await blobs.due(Date.now() + 2000 * MINUTE, 10)).toEqual([]),
    );
  });

  test('a ready item isn’t cancelled, nor an uploading one deleted', async () => {
    const { owner, id } = await setUp();
    const bare = { code: Code.FailedPrecondition, item: undefined };
    const ready = await addReady(api, owner, id);
    const { item } = await addItem(owner, id);
    expect(
      await refusal(owner.items().cancelItem(call(owner, ready))),
    ).toMatchObject(bare);
    expect(
      await refusal(owner.items().deleteItem(call(owner, item!.id))),
    ).toMatchObject(bare);
  });

  test('with storage down an item still ends, and its blob stays due', async () => {
    const { owner, id } = await setUp();
    const ready = await addReady(api, owner, id);
    api.stores.storage.down(true);
    const item = await owner.items().deleteItem(call(owner, ready));
    expect(item.state).toBe(DELETED);
    expect(await api.stores.blobs.due(Date.now(), 10)).toEqual([
      `clipboards/${id}/${ready}`,
    ]);
  });

  test('an unknown item, and one of a closed clipboard', async () => {
    const { owner, id } = await setUp();
    const ready = await addReady(api, owner, id);
    for (const itemId of ['a'.repeat(26), 'not an item', '']) {
      expect(
        (await refusal(owner.items().deleteItem(call(owner, itemId)))).code,
      ).toBe(Code.NotFound);
    }
    await owner.calls().closeClipboard({ id, streamId: owner.id });
    expect(
      await refusal(owner.items().deleteItem(call(owner, ready))),
    ).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
  });
});

describe('AddItemKeys', () => {
  const give = (
    s: SetUp,
    keys: { itemId: string; wrappedKey: Uint8Array }[],
    over: { streamId?: string; memberId?: string; from?: TestTab } = {},
  ) =>
    (over.from ?? s.owner).items().addItemKeys({
      clipboardId: s.id,
      streamId: over.streamId ?? (over.from ?? s.owner).id,
      memberId: over.memberId ?? s.memberId,
      keys,
    });

  test('gives a joined member the owner’s items, uploads included', async () => {
    const s = await setUp();
    const ready = await addReady(api, s.owner, s.id);
    const { item } = await addItem(s.owner, s.id);
    const heard = await listen(s.owner, s.member);
    await give(s, [
      { itemId: ready, wrappedKey: KEY },
      { itemId: item!.id, wrappedKey: KEY },
    ]);
    for (const itemId of [ready, item!.id]) {
      const { readers } = (await storedItem(api, itemId))!;
      expect(readers.map((r) => r.memberId)).toEqual([s.memberId]);
    }
    await vi.waitFor(() => expect(heard).toHaveLength(4));
    await s.member.items().getDownloadUrl(call(s.member, ready));
  });

  test('replaces a key that’s there, and keeps when it was downloaded', async () => {
    const s = await setUp();
    const ready = await addReady(api, s.owner, s.id, forMember(s.memberId));
    await s.member.items().endDownload(ended(s.member, ready, true));
    const wrappedKey = new Uint8Array(60).fill(8);
    await give(s, [{ itemId: ready, wrappedKey }]);
    const { readers } = (await storedItem(api, ready))!;
    expect(readers).toHaveLength(1);
    expect(readers[0]!.wrappedKey).toEqual(wrappedKey);
    expect(readers[0]!.downloadedAt).toBeDefined();
  });

  test('is the owner tab’s, for its own items and a joined member', async () => {
    const s = await setUp({ CLIPBOARD_MAX_ITEMS: '2' });
    const itemId = await addReady(api, s.owner, s.id);
    const members = await addReady(api, s.member, s.id, forOwner);
    const waiting = await tab();
    const waitingId = await joinAs(api, s.id, waiting, Member_Status.PENDING);
    const key = { itemId, wrappedKey: KEY };
    const codeOf = async (call: Promise<unknown>) => (await refusal(call)).code;
    expect(await codeOf(give(s, [key], { from: s.member }))).toBe(
      Code.PermissionDenied,
    );
    expect(await codeOf(give(s, [{ ...key, itemId: members }]))).toBe(
      Code.PermissionDenied,
    );
    expect(await codeOf(give(s, [key], { memberId: waitingId }))).toBe(
      Code.InvalidArgument,
    );
    expect(await codeOf(give(s, [key], { memberId: 'a'.repeat(26) }))).toBe(
      Code.NotFound,
    );
    const unknown = { ...key, itemId: 'a'.repeat(26) };
    expect(await codeOf(give(s, [key, unknown]))).toBe(Code.NotFound);
    for (const keys of [
      [key, key],
      [key, unknown, { ...key, itemId: 'b'.repeat(26) }],
      [{ ...key, wrappedKey: new Uint8Array(129) }],
      [{ ...key, wrappedKey: new Uint8Array() }],
    ]) {
      expect(await codeOf(give(s, keys))).toBe(Code.InvalidArgument);
    }
    // Nothing was written by any of them.
    expect((await storedItem(api, itemId))!.readers).toEqual([]);
  });

  test('a member that leaves meanwhile keeps no key', async () => {
    const s = await setUp();
    const itemId = await addReady(api, s.owner, s.id);
    justBefore('update', () =>
      s.member
        .calls()
        .leaveClipboards({ clipboardIds: [s.id], streamId: s.member.id }),
    );
    await give(s, [{ itemId, wrappedKey: KEY }]);
    expect((await storedItem(api, itemId))!.readers).toEqual([]);
  });
});

describe('EndDownload', () => {
  const start = (t: TestTab, itemId: string) =>
    t.items().getDownloadUrl(call(t, itemId));
  const end = (t: TestTab, itemId: string, completed: boolean) =>
    t.items().endDownload(ended(t, itemId, completed));
  const reader = async (itemId: string) =>
    (await storedItem(api, itemId))!.readers[0]!;

  async function sent() {
    const s = await setUp();
    const itemId = await addReady(api, s.owner, s.id, forMember(s.memberId));
    return { ...s, itemId };
  }

  test('completed: downloaded from then on, and the owner hears once', async () => {
    const { owner, member, id, itemId } = await sent();
    await start(member, itemId);
    const heard = await listen(owner, member);
    await end(member, itemId, true);
    const { downloadedAt, downloadingSince } = await reader(itemId);
    expect(downloadedAt).toBeDefined();
    expect(downloadingSince).toBeUndefined();
    // Downloaded again, whatever comes of it: nothing to tell.
    await start(member, itemId);
    await end(member, itemId, true);
    await start(member, itemId);
    await end(member, itemId, false);
    expect(await reader(itemId)).toMatchObject({ downloadedAt });
    expect((await reader(itemId)).downloadingSince).toBeUndefined();
    await vi.waitFor(() => expect(heard).toEqual([`0: ${id}/${itemId}`]));
  });

  test('not completed: neither downloading nor downloaded, until the next try', async () => {
    const { owner, member, id, itemId } = await sent();
    await start(member, itemId);
    const heard = await listen(owner, member);
    await end(member, itemId, false);
    // Said twice: nothing changed the second time.
    await end(member, itemId, false);
    expect((await reader(itemId)).downloadingSince).toBeUndefined();
    expect((await reader(itemId)).downloadedAt).toBeUndefined();
    await start(member, itemId);
    expect((await reader(itemId)).downloadingSince).toBeDefined();
    await vi.waitFor(() =>
      expect(heard).toEqual([`0: ${id}/${itemId}`, `0: ${id}/${itemId}`]),
    );
  });

  test('the owner’s download of a member’s item reaches that member', async () => {
    const { owner, member, id } = await setUp();
    const itemId = await addReady(api, member, id, forOwner);
    const heard = await listen(owner, member);
    await end(owner, itemId, true);
    expect((await reader(itemId)).downloadedAt).toBeDefined();
    await vi.waitFor(() => expect(heard).toEqual([`1: ${id}/${itemId}`]));
  });

  test('needs a key, a ready item and a place in the clipboard', async () => {
    const { owner, member, memberId, id } = await setUp();
    const withoutKey = await addReady(api, owner, id);
    const { item } = await addItem(owner, id, forMember(memberId));
    const codeOf = async (t: TestTab, itemId: string) =>
      (await refusal(end(t, itemId, true))).code;
    expect(await codeOf(member, withoutKey)).toBe(Code.PermissionDenied);
    expect(await codeOf(owner, withoutKey)).toBe(Code.PermissionDenied);
    expect(await codeOf(member, item!.id)).toBe(Code.FailedPrecondition);
    expect(await codeOf(await tab(), withoutKey)).toBe(Code.PermissionDenied);
    expect(await codeOf(member, 'a'.repeat(26))).toBe(Code.NotFound);
  });
});

describe('GetDownloadUrl', () => {
  const download = (t: TestTab, itemId: string) =>
    t.items().getDownloadUrl(call(t, itemId));

  test('a key holder downloads a ready item; the owner sees it start, once', async () => {
    const { owner, member, memberId, id } = await setUp();
    const itemId = await addReady(api, owner, id, forMember(memberId));
    const heard = await listen(owner, member);
    const before = Date.now();
    const { url, expiresAt } = await download(member, itemId);
    expect(timestampMs(expiresAt!)).toBeGreaterThanOrEqual(before + 5 * MINUTE);
    expect(api.stores.storage.get(url).body).toEqual(
      new Uint8Array(10).fill(1),
    );
    const reader = async () => (await storedItem(api, itemId))!.readers[0]!;
    const since = (await reader()).downloadingSince;
    expect(since).toBeDefined();
    // Started isn't downloaded.
    expect((await reader()).downloadedAt).toBeUndefined();
    await download(member, itemId);
    expect((await reader()).downloadingSince).toEqual(since);
    await vi.waitFor(() => expect(heard).toEqual([`0: ${id}/${itemId}`]));
  });

  test('the owner downloads a member’s item, and that member hears', async () => {
    const { owner, member, id } = await setUp();
    const itemId = await addReady(api, member, id, forOwner);
    const heard = await listen(owner, member);
    const { url } = await download(owner, itemId);
    expect(api.stores.storage.get(url).status).toBe(200);
    expect(
      (await storedItem(api, itemId))!.readers[0]!.downloadingSince,
    ).toBeDefined();
    await vi.waitFor(() => expect(heard).toEqual([`1: ${id}/${itemId}`]));
  });

  test('needs a key and a ready item', async () => {
    const { owner, member, memberId, id } = await setUp();
    const withoutKey = await addReady(api, owner, id);
    const { item } = await addItem(owner, id, forMember(memberId));
    const codeOf = async (t: TestTab, itemId: string) =>
      (await refusal(download(t, itemId))).code;
    expect(await codeOf(member, withoutKey)).toBe(Code.PermissionDenied);
    // Its uploader has the content already.
    expect(await codeOf(owner, withoutKey)).toBe(Code.PermissionDenied);
    expect(await codeOf(member, item!.id)).toBe(Code.FailedPrecondition);
  });

  test('gives no URL after the item, the membership or the clipboard ended', async () => {
    const s = await setUp();
    const keys = forMember(s.memberId);
    const deleted = await addReady(api, s.owner, s.id, keys);
    const kept = await addReady(api, s.owner, s.id, keys);
    await s.owner.items().deleteItem(call(s.owner, deleted));
    expect((await refusal(download(s.member, deleted))).code).toBe(
      Code.NotFound,
    );
    // The owner being gone doesn't matter.
    await s.owner
      .calls()
      .leaveClipboards({ clipboardIds: [s.id], streamId: s.owner.id });
    await download(s.member, kept);
    const second = await tab();
    const secondId = await joinAs(api, s.id, second);
    expect(secondId).toBeDefined();
    await s.member
      .calls()
      .leaveClipboards({ clipboardIds: [s.id], streamId: s.member.id });
    expect((await refusal(download(s.member, kept))).code).toBe(
      Code.PermissionDenied,
    );
    await second
      .calls()
      .leaveClipboards({ clipboardIds: [s.id], streamId: second.id });
    expect(await refusal(download(second, kept))).toMatchObject({
      reason: ClipboardError_Reason.CLOSED,
    });
  });

  test('downloads count per network, and an anonymous one its bytes', async () => {
    const { owner, member, memberId, id } = await setUp(
      {
        RATE_LIMIT_DOWNLOADS_PER_IP: '3/1h',
        RATE_LIMIT_DOWNLOAD_BYTES_PER_IP: '15/1h',
      },
      { owner: { user: 'u1', ip: '192.0.2.1' } },
    );
    const busy = { code: Code.ResourceExhausted, item: undefined };
    const owners = await addReady(api, owner, id, forMember(memberId));
    const members = await addReady(api, member, id, forOwner);
    await download(member, owners);
    expect(await refusal(download(member, owners))).toMatchObject(busy);
    // Signed in, only the number of downloads counts.
    await download(owner, members);
    await download(owner, members);
    await download(owner, members);
    expect(await refusal(download(owner, members))).toMatchObject(busy);
  });
});

describe('What follows from a clipboard change', () => {
  /** Two items of the owner's and two of the member's: one ready and one uploading each. */
  async function withItems() {
    const s = await setUp();
    const keys = forMember(s.memberId);
    const ownerReady = await addReady(api, s.owner, s.id, keys);
    const ownerUploading = (await addItem(s.owner, s.id, keys)).item!.id;
    const memberReady = await addReady(api, s.member, s.id, forOwner);
    const memberUploading = (await addItem(s.member, s.id, forOwner)).item!.id;
    const ids = { ownerReady, ownerUploading, memberReady, memberUploading };
    /** Each item's state, live or ended. */
    const states = async () => {
      const { items } = api.stores;
      const all = Object.values(ids);
      const live = await items.getMany(s.id, all);
      const ended = await items.ended(s.id, all);
      return Object.fromEntries(
        Object.entries(ids).map(([name, id]) => [
          name,
          (live.get(id) ?? ended.get(id))?.state,
        ]),
      );
    };
    return { ...s, ids, states };
  }

  test('the clipboard closes: every item and blob goes, with no item event', async () => {
    const s = await withItems();
    const heard = await listen(s.owner, s.member);
    await s.owner.calls().closeClipboard({ id: s.id, streamId: s.owner.id });
    await storageEmpty();
    expect(await api.stores.items.list(s.id)).toEqual([]);
    expect(await s.states()).toEqual({});
    expect(await api.stores.uploads.due(Date.now(), 10)).toEqual([]);
    expect(heard).toEqual([]);
  });

  test('the owner leaves: uploads fail, members’ items go, its own ready ones stay', async () => {
    const s = await withItems();
    await s.owner
      .calls()
      .leaveClipboards({ clipboardIds: [s.id], streamId: s.owner.id });
    expect(await s.states()).toEqual({
      ownerReady: READY,
      ownerUploading: FAILED,
      memberReady: DELETED,
      memberUploading: FAILED,
    });
    await vi.waitFor(() =>
      expect(api.stores.storage.keys()).toEqual([
        `clipboards/${s.id}/${s.ids.ownerReady}`,
      ]),
    );
  });

  test.each([
    [
      'leaves',
      ({ member, id }: SetUp) =>
        member
          .calls()
          .leaveClipboards({ clipboardIds: [id], streamId: member.id }),
    ],
    [
      'is removed',
      ({ owner, memberId, id }: SetUp) =>
        owner
          .calls()
          .removeMember({ clipboardId: id, memberId, streamId: owner.id }),
    ],
  ] as const)(
    'a member %s: its uploads fail, its keys go, its ready items stay',
    async (_, act) => {
      const s = await withItems();
      await act(s);
      expect(await s.states()).toEqual({
        ownerReady: READY,
        ownerUploading: UPLOADING,
        memberReady: READY,
        memberUploading: FAILED,
      });
      for (const itemId of [s.ids.ownerReady, s.ids.ownerUploading]) {
        expect((await storedItem(api, itemId))!.readers).toEqual([]);
      }
      // The owner can still read what the member sent.
      await s.owner.items().getDownloadUrl(call(s.owner, s.ids.memberReady));
    },
  );

  test('a member’s upload that gets ready as the owner leaves is deleted', async () => {
    const s = await setUp();
    const created = await addItem(s.member, s.id, forOwner);
    putParts(api, created, created.uploadUrls);
    const itemId = created.item!.id;
    justBefore('end', () =>
      s.member.items().completeItem(call(s.member, itemId)),
    );
    await s.owner
      .calls()
      .leaveClipboards({ clipboardIds: [s.id], streamId: s.owner.id });
    const ended = await api.stores.items.ended(s.id, [itemId]);
    expect(ended.get(itemId)?.state).toBe(DELETED);
    await storageEmpty();
  });
});
