import { Code } from '@connectrpc/connect';
import {
  generateClipboardKeyPair,
  generateOwnerNonce,
  keyCommitment,
  randomBytes,
} from '@clipboard/crypto';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Clipboard_KeyAlgorithm,
  Item_Kind,
  Item_State,
  ItemError_Reason,
  ItemErrorSchema,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import {
  ITEM_MAX_PARTS,
  ITEM_MAX_SIZE,
  UPLOAD_URLS_PER_CALL_MAX,
  WRAPPED_KEY_MAX_SIZE,
} from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import { partsFit } from '../../client/items/upload';
import { rejection, setup } from '../testing/raw';
import type { MockServerOptions } from './index';
import { defaultOptions } from './limits';

/* The mock's item RPCs and its storage, called directly. */

const KiB = 1024;
const MINUTE = 60_000;
/** 600 KiB of plaintext, encrypted: 1 + 614 400 + 10 tags. */
const SIZE = 614_561;

/** An owner tab, and a member that joined it with the code. */
async function scene(opts: Partial<MockServerOptions> = {}) {
  const s = setup(opts);
  const owner = s.device();
  const ownerTab = await owner.tab();
  const c = await owner.start(ownerTab.streamId);
  const member = s.device();
  const memberTab = await member.tab();
  const keyPair = await generateClipboardKeyPair();
  const at = { clipboardId: c.id, streamId: memberTab.streamId };
  const asked = await member.clipboards.requestJoin({
    ...at,
    keyCommitment: await keyCommitment(c.id, keyPair.publicKey),
    keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
    code: c.code,
  });
  const memberId = asked.members[0]!.id;
  const ownerAt = { clipboardId: c.id, streamId: ownerTab.streamId, memberId };
  await owner.clipboards.answerJoin({
    ...ownerAt,
    ownerNonce: generateOwnerNonce(),
  });
  await member.clipboards.revealJoin({
    ...at,
    memberId,
    publicKey: keyPair.publicKey,
  });
  await owner.clipboards.acceptJoin(ownerAt);

  const create = (
    o: {
      size?: bigint;
      keys?: { memberId?: string; wrappedKey: Uint8Array }[];
    } = {},
  ) =>
    owner.items.createItem({
      clipboardId: c.id,
      streamId: ownerTab.streamId,
      kind: Item_Kind.FILE,
      size: BigInt(SIZE),
      encryptedHeader: randomBytes(64),
      wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
      keys: [{ memberId, wrappedKey: randomBytes(61) }],
      ...o,
    });

  /** PUTs `body` to `url` through the mock storage, moving its clock. */
  async function put(url: string, body: Uint8Array<ArrayBuffer>) {
    const res = s.server.storageFetch(url, { method: 'PUT', body });
    await s.clock.advance(MINUTE);
    return res;
  }

  async function get(url: string, headers: Record<string, string> = {}) {
    const res = await s.server.storageFetch(url, { headers });
    const body = res.arrayBuffer();
    await s.clock.advance(MINUTE);
    return { status: res.status, bytes: new Uint8Array(await body) };
  }

  return {
    s,
    owner,
    ownerTab,
    c,
    member,
    memberTab,
    memberId,
    create,
    put,
    get,
  };
}

/** `n` bytes of a pattern that starts at `seed`. */
function bytes(n: number, seed = 0): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: n }, (_, i) => (i + seed) & 0xff);
}

const partSizes = (size: number, part: number) =>
  Array.from({ length: Math.ceil(size / part) }, (_, i) =>
    Math.min(part, size - i * part),
  );

describe('the mock item service and storage', () => {
  test('CreateItem gives 256 KiB parts and signed URLs on the mock storage host', async () => {
    const { create } = await scene();
    const res = await create();
    expect(res.partSize).toBe(BigInt(256 * KiB));
    expect(res.partCount).toBe(3);
    expect(res.item?.state).toBe(Item_State.UPLOADING);
    expect(res.uploadUrls.map((u) => u.part)).toEqual([1, 2, 3]);
    const id = res.item!.id;
    for (const u of res.uploadUrls) {
      expect(u.url).toMatch(
        new RegExp(
          `^https://mock\\.storage\\.invalid/${id}/${u.part}\\?sig=[a-z2-7]+$`,
        ),
      );
    }
  });

  test('a 10 GB item gets larger parts, no more than ITEM_MAX_PARTS of them', async () => {
    // Everyone may send what the paid tier may: items up to 10 GB.
    const paid = defaultOptions().limits.paid;
    const { create } = await scene({
      limits: { anonymous: paid, free: paid, paid },
    });
    const res = await create({ size: BigInt(ITEM_MAX_SIZE) });
    expect(res.partCount).toBeLessThanOrEqual(ITEM_MAX_PARTS);
    // As large as they must be, and no larger.
    expect(res.partSize).toBe(
      BigInt(Math.ceil(ITEM_MAX_SIZE / ITEM_MAX_PARTS)),
    );
    expect(res.uploadUrls).toHaveLength(UPLOAD_URLS_PER_CALL_MAX);
    // The web app takes these parts.
    expect(partsFit(ITEM_MAX_SIZE, res.partSize, res.partCount)).toBe(true);
  });

  test('CompleteItem refuses missing parts with UPLOAD_INCOMPLETE and lists them, then completes, and the member sees it', async () => {
    const { owner, ownerTab, memberTab, create, put } = await scene();
    const res = await create();
    const itemId = res.item!.id;
    const sizes = partSizes(SIZE, 256 * KiB);
    for (const u of res.uploadUrls.slice(0, 2)) {
      expect((await put(u.url, bytes(sizes[u.part - 1]!))).status).toBe(200);
    }
    const at = { itemId, streamId: ownerTab.streamId };
    const err = await rejection(owner.items.completeItem(at));
    expect(err.code).toBe(Code.FailedPrecondition);
    expect(err.findDetails(ItemErrorSchema)[0]).toMatchObject({
      reason: ItemError_Reason.UPLOAD_INCOMPLETE,
      missingParts: [3],
    });
    const last = res.uploadUrls[2]!;
    expect((await put(last.url, new Uint8Array(sizes[2]!))).status).toBe(200);
    expect((await owner.items.completeItem(at)).state).toBe(Item_State.READY);
    // Again on a ready item: unchanged.
    expect((await owner.items.completeItem(at)).state).toBe(Item_State.READY);
    await vi.waitFor(() =>
      expect(memberTab.itemEvents().at(-1)).toMatchObject({
        id: itemId,
        state: Item_State.READY,
      }),
    );
    expect(memberTab.itemEvents().at(-1)?.wrappedKey?.length).toBe(61);
    expect(memberTab.itemEvents().at(-1)?.readers).toEqual([]);
  });

  test('storage refuses a part over its signed size, an expired URL and a changed signature, and never leaves the mock', async () => {
    const { s, create, put } = await scene();
    const res = await create();
    const [first] = res.uploadUrls;
    expect((await put(first!.url, new Uint8Array(256 * KiB + 1))).status).toBe(
      400,
    );
    const changed = first!.url.replace(/sig=.*/, 'sig=abc');
    expect((await put(changed, new Uint8Array(10))).status).toBe(403);
    await s.clock.advance(16 * MINUTE);
    expect((await put(first!.url, new Uint8Array(10))).status).toBe(403);
    await expect(
      s.server.storageFetch('https://example.com/x', { method: 'PUT' }),
    ).rejects.toThrow(TypeError);
  });

  test('CreateItem: only the owner tab or a joined member, with the keys the docs allow', async () => {
    const { s, c, member, memberTab, memberId, create } = await scene();
    const asMember = (keys: { memberId?: string; wrappedKey: Uint8Array }[]) =>
      member.items.createItem({
        clipboardId: c.id,
        streamId: memberTab.streamId,
        kind: Item_Kind.TEXT,
        size: 100n,
        encryptedHeader: randomBytes(40),
        wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
        keys,
      });
    const key = () => randomBytes(61);
    // A member wraps for the owner only, exactly once.
    expect(
      (await rejection(asMember([{ memberId, wrappedKey: key() }]))).code,
    ).toBe(Code.InvalidArgument);
    expect(
      (
        await rejection(
          asMember([{ wrappedKey: key() }, { wrappedKey: key() }]),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    expect((await asMember([{ wrappedKey: key() }])).item?.memberId).toBe(
      memberId,
    );
    // The owner: one per joined member, none for anyone else.
    expect(
      (await rejection(create({ keys: [{ wrappedKey: key() }] }))).code,
    ).toBe(Code.InvalidArgument);
    expect(
      (
        await rejection(
          create({ keys: [{ memberId: 'nobody', wrappedKey: key() }] }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    expect(
      (
        await rejection(
          create({
            keys: [
              { memberId, wrappedKey: key() },
              { memberId, wrappedKey: key() },
            ],
          }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    expect((await rejection(create({ size: 0n }))).code).toBe(
      Code.InvalidArgument,
    );
    expect(
      (
        await rejection(
          create({
            keys: [
              { memberId, wrappedKey: randomBytes(WRAPPED_KEY_MAX_SIZE + 1) },
            ],
          }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    const big = await rejection(create({ size: 10n * 1024n * 1024n + 1n }));
    expect(big.code).toBe(Code.ResourceExhausted);
    expect(big.findDetails(ItemErrorSchema)[0]?.reason).toBe(
      ItemError_Reason.TOO_LARGE,
    );
    expect((await create({ keys: [] })).item?.readers).toEqual([]);
    // Anyone else may not.
    const stranger = s.device();
    const tab = await stranger.tab();
    const err = await rejection(
      stranger.items.createItem({
        clipboardId: c.id,
        streamId: tab.streamId,
        kind: Item_Kind.TEXT,
        size: 100n,
        encryptedHeader: randomBytes(40),
        wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
        keys: [{ wrappedKey: key() }],
      }),
    );
    expect(err.code).toBe(Code.PermissionDenied);
  });

  test("the contract's bounds come from @clipboard/config: wrapped keys and upload URLs", async () => {
    // Parts small enough for an anonymous item to need more URLs than a call gives.
    const partSize = 16 * KiB;
    const { owner, ownerTab, c, memberId, create } = await scene({ partSize });
    const at = { streamId: ownerTab.streamId };

    // A wrapped key of WRAPPED_KEY_MAX_SIZE bytes is taken; one byte more isn't.
    const big = await create({
      size: BigInt((UPLOAD_URLS_PER_CALL_MAX + 1) * partSize),
      keys: [{ memberId, wrappedKey: randomBytes(WRAPPED_KEY_MAX_SIZE) }],
    });
    const tooLong = randomBytes(WRAPPED_KEY_MAX_SIZE + 1);
    expect(
      (await rejection(create({ keys: [{ memberId, wrappedKey: tooLong }] })))
        .code,
    ).toBe(Code.InvalidArgument);
    const addKey = (wrappedKey: Uint8Array) =>
      owner.items.addItemKeys({
        ...at,
        clipboardId: c.id,
        memberId,
        keys: [{ itemId: big.item!.id, wrappedKey }],
      });
    await addKey(randomBytes(WRAPPED_KEY_MAX_SIZE));
    expect((await rejection(addKey(tooLong))).code).toBe(Code.InvalidArgument);

    // CreateItem gives at most UPLOAD_URLS_PER_CALL_MAX URLs, and so does
    // GetUploadUrls, which refuses to be asked for more.
    expect(big.partCount).toBe(UPLOAD_URLS_PER_CALL_MAX + 1);
    expect(big.uploadUrls).toHaveLength(UPLOAD_URLS_PER_CALL_MAX);
    const urls = (firstPart: number, count: number) =>
      owner.items.getUploadUrls({
        ...at,
        itemId: big.item!.id,
        firstPart,
        count,
      });
    expect((await urls(1, UPLOAD_URLS_PER_CALL_MAX)).uploadUrls).toHaveLength(
      UPLOAD_URLS_PER_CALL_MAX,
    );
    expect(
      (await urls(UPLOAD_URLS_PER_CALL_MAX + 1, UPLOAD_URLS_PER_CALL_MAX))
        .uploadUrls,
    ).toHaveLength(1);
    expect((await rejection(urls(1, UPLOAD_URLS_PER_CALL_MAX + 1))).code).toBe(
      Code.InvalidArgument,
    );
  });

  test('cancel, delete and download: only the right side, in the right state', async () => {
    const { owner, ownerTab, member, memberTab, memberId, create, put, get } =
      await scene();
    const res = await create();
    const itemId = res.item!.id;
    const asOwner = { itemId, streamId: ownerTab.streamId };
    const asMember = { itemId, streamId: memberTab.streamId };
    expect((await rejection(member.items.cancelItem(asMember))).code).toBe(
      Code.PermissionDenied,
    );
    expect((await rejection(owner.items.deleteItem(asOwner))).code).toBe(
      Code.FailedPrecondition,
    );
    expect((await rejection(member.items.getDownloadUrl(asMember))).code).toBe(
      Code.FailedPrecondition,
    );

    const bodies = partSizes(SIZE, 256 * KiB).map((n, i) => bytes(n, i + 1));
    for (const u of res.uploadUrls) {
      await put(u.url, bodies[u.part - 1]!);
    }
    await owner.items.completeItem(asOwner);

    expect((await rejection(owner.items.cancelItem(asOwner))).code).toBe(
      Code.FailedPrecondition,
    );
    // The uploader holds no key: it may not download its own item.
    expect((await rejection(owner.items.getDownloadUrl(asOwner))).code).toBe(
      Code.PermissionDenied,
    );
    expect((await rejection(member.items.deleteItem(asMember))).code).toBe(
      Code.PermissionDenied,
    );

    const { url } = await member.items.getDownloadUrl(asMember);
    expect(url).toMatch(
      new RegExp(
        `^https://mock\\.storage\\.invalid/${itemId}\\?sig=[a-z2-7]+$`,
      ),
    );
    const whole = await get(url);
    expect(whole.status).toBe(200);
    expect(whole.bytes.length).toBe(SIZE);
    expect(whole.bytes.slice(0, 10)).toEqual(bodies[0]!.slice(0, 10));
    const ranged = await get(url, { range: 'bytes=262144-262153' });
    expect(ranged.status).toBe(206);
    expect(ranged.bytes).toEqual(bodies[1]!.slice(0, 10));
    const reader = () =>
      ownerTab
        .itemEvents()
        .at(-1)
        ?.readers.find((r) => r.memberId === memberId);
    await vi.waitFor(() => expect(reader()?.downloadingSince).toBeDefined());
    expect(reader()?.downloadedAt).toBeUndefined();
    const end = (completed: boolean) =>
      member.items.endDownload({ ...asMember, completed });
    await end(false);
    await vi.waitFor(() => expect(reader()?.downloadingSince).toBeUndefined());
    await end(true);
    await vi.waitFor(() => expect(reader()?.downloadedAt).toBeDefined());
    expect(
      (
        await rejection(
          owner.items.endDownload({ ...asOwner, completed: true }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);

    expect((await owner.items.deleteItem(asOwner)).state).toBe(
      Item_State.DELETED,
    );
    expect((await rejection(member.items.getDownloadUrl(asMember))).code).toBe(
      Code.NotFound,
    );
    expect((await get(url)).status).toBe(404);
  });

  test('a closed clipboard takes its blobs with it', async () => {
    const { owner, ownerTab, member, memberTab, c, create, put, get } =
      await scene();
    const res = await create({ size: 100n });
    const itemId = res.item!.id;
    await put(res.uploadUrls[0]!.url, new Uint8Array(100));
    await owner.items.completeItem({ itemId, streamId: ownerTab.streamId });
    const { url } = await member.items.getDownloadUrl({
      itemId,
      streamId: memberTab.streamId,
    });
    expect((await get(url)).status).toBe(200);
    await owner.clipboards.closeClipboard({
      id: c.id,
      streamId: ownerTab.streamId,
    });
    expect((await get(url)).status).toBe(404);
  });

  test('item calls on a closed clipboard answer REASON_CLOSED, though its items are gone', async () => {
    const { owner, ownerTab, member, memberTab, c, create, put } =
      await scene();
    const ready = await create({ size: 100n });
    const readyId = ready.item!.id;
    await put(ready.uploadUrls[0]!.url, new Uint8Array(100));
    await owner.items.completeItem({
      itemId: readyId,
      streamId: ownerTab.streamId,
    });
    const uploading = (await create({ size: 100n })).item!.id;
    await owner.clipboards.closeClipboard({
      id: c.id,
      streamId: ownerTab.streamId,
    });

    const asOwner = (itemId: string) => ({
      itemId,
      streamId: ownerTab.streamId,
    });
    // One at a time: each is awaited as it's made, so no rejection waits
    // unhandled.
    const calls = [
      () => owner.items.getUploadUrls({ ...asOwner(uploading), firstPart: 1 }),
      () =>
        owner.items.updateUploadProgress({
          ...asOwner(uploading),
          uploadedSize: 1n,
        }),
      () => owner.items.completeItem(asOwner(uploading)),
      () => owner.items.cancelItem(asOwner(uploading)),
      () => owner.items.deleteItem(asOwner(readyId)),
      () =>
        member.items.getDownloadUrl({
          itemId: readyId,
          streamId: memberTab.streamId,
        }),
      () => create({ size: 100n }),
    ];
    for (const call of calls) {
      const err = await rejection(call());
      expect(err.code).toBe(Code.FailedPrecondition);
      expect(err.findDetails(ClipboardErrorSchema)[0]?.reason).toBe(
        ClipboardError_Reason.CLOSED,
      );
    }
    // An item no clipboard ever had is still unknown.
    const unknown = await rejection(owner.items.deleteItem(asOwner('nope')));
    expect(unknown.code).toBe(Code.NotFound);
  });

  test('a member that left or was removed may not delete what it sent', async () => {
    const { owner, ownerTab, member, memberTab, memberId, c, put } =
      await scene();
    const back = await member.items.createItem({
      clipboardId: c.id,
      streamId: memberTab.streamId,
      kind: Item_Kind.TEXT,
      size: 100n,
      encryptedHeader: randomBytes(40),
      wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
      keys: [{ wrappedKey: randomBytes(61) }],
    });
    const itemId = back.item!.id;
    await put(back.uploadUrls[0]!.url, new Uint8Array(100));
    await member.items.completeItem({ itemId, streamId: memberTab.streamId });
    await owner.clipboards.removeMember({
      clipboardId: c.id,
      streamId: ownerTab.streamId,
      memberId,
    });

    const err = await rejection(
      member.items.deleteItem({ itemId, streamId: memberTab.streamId }),
    );
    expect(err.code).toBe(Code.PermissionDenied);
    // The owner still may.
    expect(
      (await owner.items.deleteItem({ itemId, streamId: ownerTab.streamId }))
        .state,
    ).toBe(Item_State.DELETED);
  });

  test('a member that leaves: its upload fails, and its keys go', async () => {
    const { member, memberTab, ownerTab, c, create, put } = await scene();
    const mine = await create({ size: 100n });
    await put(mine.uploadUrls[0]!.url, new Uint8Array(100));
    const back = await member.items.createItem({
      clipboardId: c.id,
      streamId: memberTab.streamId,
      kind: Item_Kind.TEXT,
      size: 100n,
      encryptedHeader: randomBytes(40),
      wrapAlgorithm: WrapAlgorithm.X25519_AES_256_GCM,
      keys: [{ wrappedKey: randomBytes(61) }],
    });
    await member.clipboards.leaveClipboards({
      streamId: memberTab.streamId,
      clipboardIds: [c.id],
    });
    await vi.waitFor(() => {
      const events = ownerTab.itemEvents();
      expect(events.filter((i) => i.id === back.item!.id).at(-1)?.state).toBe(
        Item_State.FAILED,
      );
      expect(
        events.filter((i) => i.id === mine.item!.id).at(-1)?.readers,
      ).toEqual([]);
    });
  });

  test('a new stream gets each clipboard, then its items', async () => {
    const { owner, ownerTab, c, create } = await scene();
    const res = await create({ size: 100n });
    const next = await owner.tab(ownerTab.streamId, [c.id]);
    await vi.waitFor(() =>
      expect(next.events.map((e) => e.event.case)).toEqual([
        'connected',
        'limits',
        'presence',
        'clipboard',
        'item',
      ]),
    );
    expect(next.itemEvents()[0]?.id).toBe(res.item!.id);
  });
});
