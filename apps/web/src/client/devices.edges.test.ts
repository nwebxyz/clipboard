import { clone, create } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import {
  type Clipboard,
  Clipboard_Viewer,
  ClipboardSchema,
  type Event,
  EventSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices.js';
import { createTestWorld, SAM } from '../mock/testing/world.js';
import type { DeviceStore } from './identity.js';
import { clipboardOf } from './testing/engine.js';
import { deviceIdOf } from './testing/joining.js';

/*
 * Edges of own devices: an owner key replayed under another clipboard ID
 * (docs/joining.md, "The signatures"), and a logout that can't make the new
 * device (docs/devices.md, "Logging in and out").
 */

describe('a replayed owner key', () => {
  test('shown under another clipboard ID, it waits for a click instead of joining', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango);
    // A dishonest server: the clipboard's key and signature again, under
    // another ID, after the next event.
    let seen: Clipboard | undefined;
    const replays: Clipboard[] = [];
    async function* replay(events: AsyncIterable<Event>) {
      for await (const e of events) {
        const c = e.event.case === 'clipboard' ? e.event.value : undefined;
        if (c?.viewer === Clipboard_Viewer.NONE) {
          seen ??= clone(ClipboardSchema, c);
        }
        yield e;
        for (const value of replays.splice(0)) {
          yield create(EventSchema, { event: { case: 'clipboard', value } });
        }
      }
    }
    const intercept: Interceptor = (next) => async (req) => {
      const res = await next(req);
      if (!res.stream) return res;
      return { ...res, message: replay(res.message as AsyncIterable<Event>) };
    };
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );

    const fake = clone(ClipboardSchema, seen!);
    fake.id = 'replayed-clipboard';
    replays.push(fake);
    await owner.extend(id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, fake.id).join?.phase).toBe('needs-click'),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });
});

describe('logging out', () => {
  test('when the new device cannot be made, it stays logged in as it was', async () => {
    const world = createTestWorld();
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [macbook]);
    let failNext = false;
    const store: DeviceStore = {
      load: () => mango.store.load(),
      save: (d) => mango.store.save(d),
      update(fn) {
        if (!failNext) return mango.store.update(fn);
        failNext = false;
        return Promise.reject(new Error('The disk is full.'));
      },
    };
    const owner = await world.device({ user: SAM, name: 'Mango', store });

    failNext = true;
    await expect(owner.logout()).rejects.toThrow('The disk is full.');
    expect(owner.getState().user).toEqual(SAM);
    expect(deviceIdOf(owner)).toBe(mango.deviceId);
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);

    // Again: logged out, as a new device that trusts nothing.
    await owner.logout();
    expect(owner.getState().user).toBeNull();
    expect(deviceIdOf(owner)).not.toBe(mango.deviceId);
    expect((await mango.stored()).trusted).toEqual([]);
  });
});
