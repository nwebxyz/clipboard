import { Clipboard_State } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { createMemoryDeviceStore, type DeviceStore } from './identity.js';
import { clipboardOf } from './testing/engine.js';
import type { Engine } from './types.js';

/*
 * What the person asks for before the engine has started (a link opened as
 * the page loads, a drop before the device is loaded from storage) waits
 * for the start, and goes through once it's there. If the start fails, so
 * does what waited for it.
 */

const SECOND = 1000;

/** A device store whose first load waits until `open`. */
function slowStore(): { store: DeviceStore; open(): void } {
  const store = createMemoryDeviceStore();
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    store: {
      ...store,
      async load() {
        await opened;
        return store.load();
      },
    },
    open,
  };
}

async function openOwner(world: TestWorld): Promise<Engine> {
  const owner = await world.device({ name: 'Mango' });
  await vi.waitFor(() => expect(owner.getState().connection).toBe('open'));
  return owner;
}

/** Whether `p` has settled yet. */
function watched<T>(p: Promise<T>) {
  const state = { settled: false };
  p.then(
    () => (state.settled = true),
    () => (state.settled = true),
  );
  return state;
}

describe('before the engine has started', () => {
  test('a code join waits for the device to load, then goes through', async () => {
    const world = createTestWorld();
    const owner = await openOwner(world);
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    const slow = slowStore();
    const kiwi = await world.device({
      name: 'Kiwi',
      store: slow.store,
      start: false,
    });

    const started = kiwi.start();
    const joined = kiwi.joinByCode(code);
    const join = watched(joined);
    await world.clock.advance(SECOND);
    expect(join.settled).toBe(false);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);

    slow.open();
    await started;
    await expect(joined).resolves.toBe(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });

  test('a start asked for before start() is called goes through once it is', async () => {
    const world = createTestWorld();
    const kiwi = await world.device({ name: 'Kiwi', start: false });

    const created = kiwi.startClipboard([]);
    const create = watched(created);
    await world.clock.advance(SECOND);
    expect(create.settled).toBe(false);

    await kiwi.start();
    const id = await created;
    expect(clipboardOf(kiwi, id).role).toBe('owner');
    expect(clipboardOf(kiwi, id).clipboard.state).toBe(Clipboard_State.OPEN);
  });

  test('a start that fails: what waited for it fails the same way', async () => {
    const world = createTestWorld();
    const broken: DeviceStore = {
      ...createMemoryDeviceStore(),
      load: () => Promise.reject(new Error('No storage in this browser.')),
    };
    const kiwi = await world.device({
      name: 'Kiwi',
      store: broken,
      start: false,
    });

    const joined = expect(kiwi.joinByCode('ABC-000')).rejects.toThrow(
      'No storage in this browser.',
    );
    const created = expect(kiwi.startClipboard([])).rejects.toThrow(
      'No storage in this browser.',
    );
    await expect(kiwi.start()).rejects.toThrow('No storage in this browser.');
    await joined;
    await created;
    // Asked again later, it fails at once with the same failure.
    await expect(kiwi.joinByCode('ABC-000')).rejects.toThrow(
      'No storage in this browser.',
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });

  test('stopped before it started: what waited fails', async () => {
    const world = createTestWorld();
    const slow = slowStore();
    const kiwi = await world.device({
      name: 'Kiwi',
      store: slow.store,
      start: false,
    });
    const started = kiwi.start();
    const joined = expect(kiwi.joinByCode('ABC-000')).rejects.toThrow(
      'The engine has stopped.',
    );
    kiwi.stop();
    await joined;
    slow.open();
    await started;
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });
});
