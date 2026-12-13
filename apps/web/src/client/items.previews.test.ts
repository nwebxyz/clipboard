import { Item_Kind, Item_State } from '@clipboard/proto-gen';
import { IMAGE_PREVIEW_MAX_BYTES } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, itemsOf, KB, sample, until } from './testing/items.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { Engine, EngineDeps } from './types.js';

/*
 * An image carries a small preview in its encrypted header (docs/items.md,
 * "An item exists from the moment its upload starts"; docs/transfer-protocol.md,
 * "Item kinds"), made by the platform's preview maker, here a test double. It's
 * left out when none can be made, or when it's over IMAGE_PREVIEW_MAX_BYTES.
 */

/** The double's "decodable" images start with these bytes. */
const DECODES = new TextEncoder().encode('IMAGE');

/** A stand-in JPEG preview, as small as a real one. */
const PREVIEW = new Uint8Array(900).map((_, i) => (i * 7) & 0xff);

/**
 * A preview maker that decodes only files that start with DECODES, records
 * what it was asked, and makes a preview of `size` bytes.
 */
function previewMaker(size = PREVIEW.length) {
  const asked: { name: string; maxBytes: number }[] = [];
  const make: EngineDeps['imagePreview'] = async (file, maxBytes) => {
    asked.push({ name: file.name, maxBytes });
    const head = new Uint8Array(
      await file.slice(0, DECODES.length).arrayBuffer(),
    );
    if (!head.every((b, i) => b === DECODES[i])) {
      throw new Error('Not an image this platform decodes.');
    }
    return size === PREVIEW.length
      ? new Uint8Array(PREVIEW)
      : new Uint8Array(size).fill(1);
  };
  return { asked, make };
}

function image(name: string, decodable: boolean) {
  const body = sample(20 * KB);
  if (decodable) body.set(DECODES);
  return {
    kind: 'image' as const,
    file: new File([body], name, { type: 'image/jpeg' }),
  };
}

async function open(
  world: TestWorld,
  name: string,
  imagePreview?: EngineDeps['imagePreview'],
): Promise<Engine> {
  const engine = await world.device({ name, imagePreview });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango, with `imagePreview`, owns a clipboard Kiwi joined. */
async function joined(imagePreview: EngineDeps['imagePreview']) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango', imagePreview);
  const joiner = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  await joinAndReveal(joiner, id, clipboardOf(owner, id).clipboard.code);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toMatch(CHECK_CODE),
  );
  await owner.approve(id, rowOf(owner, id, joiner).member.id);
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('joined'),
  );
  return { world, owner, joiner, id };
}

/** The joiner's decrypted headers of what the owner sent, in order. */
async function received(s: Awaited<ReturnType<typeof joined>>, n: number) {
  await until(s.world.clock, () =>
    expect(
      itemsOf(s.joiner, s.id).filter(
        (i) => i.readable && i.item.state === Item_State.READY,
      ),
    ).toHaveLength(n),
  );
  return itemsOf(s.joiner, s.id).map((i) => i.header);
}

describe('an image carries a small preview', () => {
  test("an image's header has the preview, within the limit, on both sides", async () => {
    const { asked, make } = previewMaker();
    const s = await joined(make);
    await s.owner.addItems(s.id, [image('IMG_2041.jpg', true)]);
    const [header] = await received(s, 1);
    expect(header?.imagePreview).toEqual(PREVIEW);
    expect(header?.imagePreview?.length).toBeLessThanOrEqual(
      IMAGE_PREVIEW_MAX_BYTES,
    );
    expect(header?.fileName).toBe('IMG_2041.jpg');
    expect(asked).toEqual([
      { name: 'IMG_2041.jpg', maxBytes: IMAGE_PREVIEW_MAX_BYTES },
    ]);
    // The uploader shows the same header.
    const own = itemsOf(s.owner, s.id)[0];
    expect(own?.header?.imagePreview).toEqual(PREVIEW);
    expect(itemOf(s.joiner, s.id, own!.item.id)?.item.kind).toBe(
      Item_Kind.IMAGE,
    );
  });

  test('an image that can’t be decoded has none, and still goes', async () => {
    const { make } = previewMaker();
    const s = await joined(make);
    await s.owner.addItems(s.id, [image('broken.jpg', false)]);
    const [header] = await received(s, 1);
    expect(header?.fileName).toBe('broken.jpg');
    expect(header?.imagePreview).toBe(undefined);
  });

  test('a preview over IMAGE_PREVIEW_MAX_BYTES is left out', async () => {
    const { make } = previewMaker(IMAGE_PREVIEW_MAX_BYTES + 1);
    const s = await joined(make);
    await s.owner.addItems(s.id, [image('huge-preview.jpg', true)]);
    const [header] = await received(s, 1);
    expect(header?.imagePreview).toBe(undefined);
  });

  test('a file, a text or a secret asks for no preview', async () => {
    const { asked, make } = previewMaker();
    const s = await joined(make);
    const notAnImage = image('photo.jpg', true);
    await s.owner.addItems(s.id, [
      { kind: 'file', file: notAnImage.file },
      { kind: 'text', text: 'hello' },
      { kind: 'secret', text: 'hunter2' },
    ]);
    const headers = await received(s, 3);
    expect(headers.every((h) => h?.imagePreview === undefined)).toBe(true);
    expect(asked).toEqual([]);
  });
});
