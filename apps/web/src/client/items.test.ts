import { create } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { generateClipboardKeyPair } from '@clipboard/crypto';
import {
  type Event,
  Event_LimitsSchema,
  Item_Kind,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  type MockServerOptions,
  type TestWorld,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import {
  digest,
  itemOf,
  itemsOf,
  KB,
  lastMine,
  sample,
  settle,
  until,
} from './testing/items';
import {
  CHECK_CODE,
  deviceIdOf,
  joinAndReveal,
  rowOf,
} from './testing/joining';
import { type Engine, StartError } from './types';

/*
 * Items (docs/items.md): the owner sends to its approved members, a member
 * sends back to the owner only, uploads go to storage in parts, and each
 * reader decrypts what it downloads. The mock's parts are 256 KB.
 */

const SECOND = 1000;

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard and Kiwi joined it with the code. */
async function joined(opts: Partial<MockServerOptions> = {}) {
  const world = createTestWorld(opts);
  const owner = await open(world, 'Mango');
  const joiner = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  const memberId = rowOf(owner, id, joiner).member.id;
  await owner.approve(id, memberId);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );
  return { world, owner, joiner, id, memberId };
}

function file(bytes: Uint8Array<ArrayBuffer>, name: string, type = '') {
  return { kind: 'file' as const, file: new File([bytes], name, { type }) };
}

describe('sending and receiving items', () => {
  test('round trip: a 600 KB file reaches the member, named, and downloads with the same bytes', async () => {
    const { world, owner, joiner, id } = await joined();
    const bytes = sample(600 * KB);
    await owner.addItems(id, [file(bytes, 'report.pdf', 'application/pdf')]);
    const sent = lastMine(owner, id);

    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        mine: false,
        readable: true,
        header: {
          fileName: 'report.pdf',
          mimeType: 'application/pdf',
          contentSize: BigInt(bytes.length),
        },
        item: { state: Item_State.READY, kind: Item_Kind.FILE },
      }),
    );
    // Two full parts and a ragged last one.
    expect(world.server.debug.calls('storage.put')).toBe(3);
    // The uploader shows its header, but holds no key to download it with.
    expect(itemOf(owner, id, sent.item.id)).toMatchObject({
      mine: true,
      readable: false,
      header: { fileName: 'report.pdf' },
    });

    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('application/pdf');
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('failed parts: two failed part uploads are sent again, and the member still gets the same bytes', async () => {
    const { world, owner, joiner, id } = await joined();
    world.server.debug.failNextPartUploads(2);
    const bytes = sample(600 * KB);
    await owner.addItems(id, [file(bytes, 'report.pdf')]);
    const sent = lastMine(owner, id);

    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY },
      }),
    );
    expect(world.server.debug.calls('storage.put')).toBe(5);
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('the ragged last part fails twice, goes again, and the member gets the same bytes', async () => {
    const { world, owner, joiner, id } = await joined();
    world.server.debug.failNextPartUploads(2, 3);
    const bytes = sample(600 * KB);
    await owner.addItems(id, [file(bytes, 'report.pdf')]);
    const sent = lastMine(owner, id);

    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    expect(world.server.debug.calls('storage.put')).toBe(5);
    const blob = await settle(
      world.clock,
      joiner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await digest(blob as Blob)).toBe(await digest(bytes));
  });

  test('send back: a member sends a text, and the owner reads it', async () => {
    const { world, owner, joiner, id, memberId } = await joined();
    await joiner.addItems(id, [{ kind: 'text', text: 'Boarding at gate 12' }]);
    const sent = lastMine(joiner, id);

    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)).toMatchObject({
        mine: false,
        readable: true,
        header: { textPreview: 'Boarding at gate 12', textLength: 19 },
        item: { state: Item_State.READY, memberId, kind: Item_Kind.TEXT },
      }),
    );
    const blob = await settle(
      world.clock,
      owner.download(sent.item.id, { kind: 'memory' }),
    );
    expect(await (blob as Blob).text()).toBe('Boarding at gate 12');
  });

  test('secrets: Reveal fetches it once, and the second call comes from memory', async () => {
    const { world, owner, joiner, id } = await joined();
    await owner.addItems(id, [{ kind: 'secret', text: 'hunter2' }]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, sent.item.id)).toMatchObject({
        readable: true,
        item: { state: Item_State.READY, kind: Item_Kind.SECRET },
      }),
    );
    // Never previewed.
    expect(itemOf(joiner, id, sent.item.id)?.header?.textPreview).toBe(
      undefined,
    );
    expect(itemOf(joiner, id, sent.item.id)?.secret).toBe(undefined);

    expect(await settle(world.clock, joiner.revealSecret(sent.item.id))).toBe(
      'hunter2',
    );
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(1);
    expect(itemOf(joiner, id, sent.item.id)?.secret).toBe('hunter2');
    expect(await joiner.revealSecret(sent.item.id)).toBe('hunter2');
    expect(world.server.debug.calls('GetDownloadUrl')).toBe(1);
  });

  test('keys only to approved keys: a member whose key changed gets nothing for the next item', async () => {
    const { world, owner, joiner, id, memberId } = await joined();
    // While its key is the approved one, it gets the owner's items.
    await owner.addItems(id, [{ kind: 'text', text: 'first' }]);
    const first = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(joiner, id, first.item.id)?.readable).toBe(true),
    );
    expect(
      itemOf(owner, id, first.item.id)?.item.readers.map((r) => r.memberId),
    ).toEqual([memberId]);

    const other = await generateClipboardKeyPair();
    world.server.debug.patchMember(id, memberId, {
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, joiner).warning).toBe('not-approved'),
    );
    await owner.addItems(id, [{ kind: 'text', text: 'second' }]);
    const second = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, second.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    // Anything still on its way would have gone by now.
    await world.clock.advance(5 * SECOND);
    expect(world.server.debug.calls('AddItemKeys')).toBe(0);
    expect(itemOf(owner, id, second.item.id)?.item.readers).toEqual([]);
    expect(itemsOf(joiner, id).map((i) => i.item.id)).toEqual([first.item.id]);
    expect(rowOf(owner, id, joiner).warning).toBe('not-approved');
  });

  test('invites: no key before Let in, then one AddItemKeys', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const kiwi = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );

    await owner.addItems(id, [{ kind: 'text', text: 'for Kiwi' }]);
    const sent = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await world.clock.advance(5 * SECOND);
    expect(world.server.debug.calls('AddItemKeys')).toBe(0);
    expect(itemsOf(kiwi, id)).toEqual([]);

    const memberId = rowOf(owner, id, kiwi).member.id;
    await owner.letIn(id, memberId);
    await until(world.clock, () =>
      expect(itemOf(kiwi, id, sent.item.id)).toMatchObject({
        readable: true,
        header: { textPreview: 'for Kiwi' },
      }),
    );
    expect(world.server.debug.calls('AddItemKeys')).toBe(1);
    await until(world.clock, () =>
      expect(
        itemOf(owner, id, sent.item.id)?.item.readers.map((r) => r.memberId),
      ).toEqual([memberId]),
    );
    await world.clock.advance(5 * SECOND);
    expect(world.server.debug.calls('AddItemKeys')).toBe(1);
  });

  test('invites: what the invited tab sends after Accept opens for the owner only at Let in', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const kiwi = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );

    await kiwi.addItems(id, [{ kind: 'text', text: 'from Kiwi' }]);
    const sent = lastMine(kiwi, id);
    await until(world.clock, () =>
      expect(itemOf(kiwi, id, sent.item.id)?.item.state).toBe(Item_State.READY),
    );
    // Held: the owner tab has the item, and opens nothing from a key it
    // hasn't let in.
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await world.clock.advance(5 * SECOND);
    const before = itemOf(owner, id, sent.item.id);
    expect(before?.readable).toBe(false);
    expect(before?.header).toBe(undefined);

    await owner.letIn(id, rowOf(owner, id, kiwi).member.id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, sent.item.id)).toMatchObject({
        readable: true,
        header: { textPreview: 'from Kiwi' },
      }),
    );
  });

  test('too large: a file over limits.max_item_size fails as too-large, and no CreateItem goes out for it', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    // The limit comes only from the stream's Limits event.
    await vi.waitFor(() =>
      expect(owner.getState().limits?.maxItemSize).toBeDefined(),
    );
    const max = owner.getState().limits?.maxItemSize;
    // The limit counts encrypted bytes, so this many plaintext bytes is over.
    const big = new File([new Uint8Array(Number(max))], 'big.bin');
    // Only some are over: the clipboard starts, and those fail.
    const id = await owner.startClipboard([
      { kind: 'file', file: big },
      { kind: 'text', text: 'Boarding at gate 12' },
    ]);
    expect(itemsOf(owner, id)).toHaveLength(2);
    expect(itemsOf(owner, id)[0]).toMatchObject({
      mine: true,
      readable: false,
      header: { fileName: 'big.bin' },
      upload: { failed: 'too-large' },
    });
    expect(itemsOf(owner, id)[1]?.upload?.failed).toBeUndefined();
    await owner.addItems(id, [{ kind: 'file', file: big }]);
    expect(itemsOf(owner, id)[2]?.upload?.failed).toBe('too-large');
    expect(world.server.debug.calls('CreateItem')).toBe(1);
  });

  test('too large, every one: the start is refused before any clipboard is made, and the slot stays free', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    await vi.waitFor(() =>
      expect(owner.getState().limits?.maxItemSize).toBeDefined(),
    );
    const max = Number(owner.getState().limits?.maxItemSize);
    const big = new File([new Uint8Array(max)], 'big.bin');
    // Encrypted, a text of max bytes is over too; each character here is
    // three bytes in UTF-8.
    const text = '€'.repeat(Math.ceil(max / 3));
    const err = await owner
      .startClipboard([
        { kind: 'file', file: big },
        { kind: 'text', text },
      ])
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(StartError);
    expect((err as StartError).reason).toBe('too-large');
    expect(world.server.debug.calls('CreateClipboard')).toBe(0);
    expect(owner.getState().clipboards).toEqual([]);
    // Anonymous, the one clipboard it may be in is still to start.
    const id = await owner.startClipboard([{ kind: 'text', text: 'Hi' }]);
    expect(clipboardOf(owner, id).role).toBe('owner');
  });

  test('too large, every one, asked before the first Limits event: refused once it comes, and no clipboard is made', async () => {
    const MAX = 1024n;
    const tier = create(Event_LimitsSchema, {
      maxItemSize: MAX,
      clipboardMaxDevices: 3,
      maxClipboards: 1,
      clipboardMaxItems: 100,
      clipboardMaxUploadedItems: 300,
    });
    const world = createTestWorld({
      limits: { anonymous: tier, free: tier, paid: tier },
    });
    // The stream's Limits event comes only on `release`, after `connected`.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    async function* holdLimits(events: AsyncIterable<Event>) {
      for await (const e of events) {
        if (e.event.case === 'limits') {
          await released;
        }
        yield e;
      }
    }
    const intercept: Interceptor = (next) => async (req) => {
      const res = await next(req);
      if (!res.stream) {
        return res;
      }
      return {
        ...res,
        message: holdLimits(res.message as AsyncIterable<Event>),
      };
    };
    const owner = await world.device({
      name: 'Mango',
      intercept,
      start: false,
    });
    const big = new File([new Uint8Array(Number(MAX))], 'big.bin');
    // As the page loads: asked before start, so before any limit is known.
    const asked = owner.startClipboard([{ kind: 'file', file: big }]).then(
      () => undefined,
      (e: unknown) => e,
    );
    void owner.start();
    await vi.waitFor(() => expect(owner.getState().connection).toBe('open'));
    await world.clock.advance(SECOND);
    expect(owner.getState().limits).toBeNull();
    release();
    const err = await asked;
    expect(err).toBeInstanceOf(StartError);
    expect((err as StartError).reason).toBe('too-large');
    expect(world.server.debug.calls('CreateClipboard')).toBe(0);
    expect(owner.getState().clipboards).toEqual([]);
  });

  test('cancel and delete: cancelling mid-upload ends it CANCELLED; the owner deletes a member item for both', async () => {
    const { world, owner, joiner, id } = await joined();
    await owner.addItems(id, [file(sample(600 * KB), 'big.bin')]);
    const up = lastMine(owner, id);
    expect(up.item.state).toBe(Item_State.UPLOADING);
    await owner.cancelItem(up.item.id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.state).toBe(
        Item_State.CANCELLED,
      ),
    );
    expect(world.server.debug.calls('CompleteItem')).toBe(0);

    await joiner.addItems(id, [{ kind: 'text', text: 'delete me' }]);
    const back = lastMine(joiner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, back.item.id)?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await owner.deleteItem(back.item.id);
    await until(world.clock, () => {
      expect(itemOf(owner, id, back.item.id)?.item.state).toBe(
        Item_State.DELETED,
      );
      expect(itemOf(joiner, id, back.item.id)?.item.state).toBe(
        Item_State.DELETED,
      );
    });
  });

  test('progress pacing: UpdateUploadProgress goes out at most once a clock second', async () => {
    const times: number[] = [];
    // Slow storage, so the upload takes a few clock seconds.
    const world = createTestWorld({ storageDelayMs: 700 });
    const record: Interceptor = (next) => (req) => {
      if (req.method.name === 'UpdateUploadProgress') {
        times.push(world.clock.now());
      }
      return next(req);
    };
    const owner = await open(world, 'Mango', record);
    const id = await owner.startClipboard([
      file(sample(2560 * KB), 'video.mp4'),
    ]);
    const up = lastMine(owner, id);
    await until(world.clock, () =>
      expect(itemOf(owner, id, up.item.id)?.item.state).toBe(Item_State.READY),
    );
    expect(times.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(SECOND);
    }
  });
});
