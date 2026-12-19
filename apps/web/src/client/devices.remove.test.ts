import type { Interceptor } from '@connectrpc/connect';
import {
  type AddItemKeysRequest,
  type CreateItemRequest,
  type Event,
  Item_State,
  Member_Status,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  ownDevices,
  prepareDevice,
  registerTrusted,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices';
import { createTestWorld, SAM, type TestWorld } from '../mock/testing/world';
import type { DeviceStore } from './identity';
import { clipboardOf } from './testing/engine';
import { itemOf, lastMine, until } from './testing/items';
import { CHECK_CODE, rowOf } from './testing/joining';
import type { Engine } from './types';

/*
 * Removing one of the account's devices (docs/devices.md, "Logging in and
 * out") only drops it from this device's trusted list: removed here, or from
 * another device, even before this tab saw it listed. A clipboard it's in
 * keeps it as a member, with keys for new items, until it closes or its user
 * presses Remove. A new request from it is a new device's.
 */

const SECOND = 1000;

/**
 * The owner's network: who each item it sends carries keys for. Presence
 * events that list `unlisted` don't reach the tab.
 */
function ownerNet() {
  const net = {
    keysFor: [] as string[],
    unlisted: undefined as string | undefined,
    intercept: undefined as unknown as Interceptor,
  };
  async function* filter(events: AsyncIterable<Event>) {
    for await (const e of events) {
      const lists =
        e.event.case === 'presence' &&
        e.event.value.myDevices.some((d) => d.id === net.unlisted);
      if (!lists) {
        yield e;
      }
    }
  }
  net.intercept = (next) => async (req) => {
    const method = req.method.name;
    if (method === 'CreateItem') {
      const msg = req.message as CreateItemRequest;
      net.keysFor.push(...msg.keys.map((k) => k.memberId ?? 'owner'));
    } else if (method === 'AddItemKeys') {
      net.keysFor.push((req.message as AddItemKeysRequest).memberId);
    }
    const res = await next(req);
    if (!res.stream) {
      return res;
    }
    return { ...res, message: filter(res.message as AsyncIterable<Event>) };
  };
  return net;
}

type Net = ReturnType<typeof ownerNet>;

/** Sends a text and waits until the owner's tab has it READY. */
async function send(world: TestWorld, owner: Engine, id: string, text: string) {
  await owner.addItems(id, [{ kind: 'text', text }]);
  const sent = lastMine(owner, id).item.id;
  await until(world.clock, () =>
    expect(itemOf(owner, id, sent)?.item.state).toBe(Item_State.READY),
  );
  return sent;
}

/** A store that refuses its next `update` once `fail.next` is set, as a full disk. */
function failingStore(store: DeviceStore) {
  const fail = { next: false };
  const wrapped: DeviceStore = {
    load: () => store.load(),
    save: (d) => store.save(d),
    update(fn) {
      if (!fail.next) {
        return store.update(fn);
      }
      fail.next = false;
      return Promise.reject(new Error('The disk is full.'));
    },
  };
  return { fail, store: wrapped };
}

/** A store whose next `update`, once `gate.hold` is set, waits for `gate.release()`. */
function gatedStore(store: DeviceStore) {
  let open = () => {};
  const gate = { hold: false, held: false, release: () => open() };
  const wrapped: DeviceStore = {
    load: () => store.load(),
    save: (d) => store.save(d),
    async update(fn) {
      if (gate.hold) {
        gate.hold = false;
        gate.held = true;
        await new Promise<void>((resolve) => (open = resolve));
      }
      return store.update(fn);
    },
  };
  return { gate, store: wrapped };
}

/**
 * Mango owns a clipboard Work MacBook joined by itself; one item went to it.
 * `o.store` stands in for Mango's store. `o.unlisted`: Mango's tab never
 * sees an account list with Work MacBook on it.
 */
async function joined(
  o: { store?: (s: DeviceStore) => DeviceStore; unlisted?: boolean } = {},
) {
  const world = createTestWorld();
  const mango = await prepareDevice('Mango');
  const macbook = await prepareDevice('Work MacBook');
  await trustEachOther(mango, macbook);
  const net = ownerNet();
  if (o.unlisted) {
    net.unlisted = macbook.deviceId;
  }
  await registerTrusted(world, mango.store);
  const owner = await world.device({
    user: SAM,
    name: mango.name,
    store: o.store?.(mango.store) ?? mango.store,
    intercept: net.intercept,
  });
  const device = await startDevice(world, macbook);
  const id = await owner.startClipboard([]);
  await vi.waitFor(() =>
    expect(clipboardOf(device, id).join?.phase).toBe('joined'),
  );
  const memberId = rowOf(owner, id, device).member.id;
  await send(world, owner, id, 'before');
  expect(net.keysFor).toEqual([memberId]);
  net.keysFor.length = 0;
  return { world, mango, macbook, owner, device, id, net };
}

/**
 * Work MacBook is still in `id`: JOINED and shown as in, with no
 * RemoveMember sent, and a key for the next item.
 */
async function expectStillMember(
  world: TestWorld,
  owner: Engine,
  device: Engine,
  id: string,
  net: Net,
) {
  const memberId = rowOf(owner, id, device).member.id;
  const later = await send(world, owner, id, 'after');
  await world.clock.advance(5 * SECOND);
  expect(world.server.debug.calls('RemoveMember')).toBe(0);
  const row = rowOf(owner, id, device);
  expect(row.member.status).toBe(Member_Status.JOINED);
  expect(row.warning).toBeUndefined();
  expect(net.keysFor).toEqual([memberId]);
  expect(itemOf(owner, id, later)?.item.readers.map((r) => r.memberId)).toEqual(
    [memberId],
  );
}

/**
 * Work MacBook's request in `later` waits for a click, shown as a new
 * device's, and Work MacBook isn't in. `code`: its check code shows too.
 */
async function expectWaitsAsNew(
  world: TestWorld,
  owner: Engine,
  device: Engine,
  later: string,
  code: boolean,
) {
  // Its key revealed, signed: what Mango would accept from a trusted device.
  await until(world.clock, () =>
    expect(rowOf(owner, later, device).member.publicKey).toHaveLength(32),
  );
  await world.clock.advance(2 * SECOND);
  const row = rowOf(owner, later, device);
  expect(row.member.status).toBe(Member_Status.PENDING);
  expect(row.newDevice).toBe(true);
  expect(clipboardOf(device, later).join?.phase).not.toBe('joined');
  if (code) {
    await vi.waitFor(() =>
      expect(rowOf(owner, later, device).checkCode).toMatch(CHECK_CODE),
    );
  }
}

/** No key went to Work MacBook for an item sent now. */
async function expectNoKeyFor(
  world: TestWorld,
  owner: Engine,
  id: string,
  net: Net,
) {
  const later = await send(world, owner, id, 'after');
  await world.clock.advance(5 * SECOND);
  expect(net.keysFor).toEqual([]);
  expect(itemOf(owner, id, later)?.item.readers).toEqual([]);
}

describe('removing a device here', () => {
  test('this device: refused, and nothing deleted', async () => {
    const world = createTestWorld();
    const { mango, owner } = await ownDevices(world);

    await expect(owner.removeDevice(mango.deviceId)).rejects.toThrow(
      'To remove this device, log out.',
    );
    expect(world.server.debug.calls('DeleteDevice')).toBe(0);
  });

  test('joined in a clipboard this tab owns: off the trusted list and deleted, but still a member that gets keys', async () => {
    const { world, mango, macbook, owner, device, id, net } = await joined();

    await owner.removeDevice(macbook.deviceId);
    expect((await mango.stored()).trusted).toEqual([]);
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    await expectStillMember(world, owner, device, id, net);
  });

  test('while the trusted list cannot be written: DeleteDevice is not called', async () => {
    let fail = { next: false };
    const { world, macbook, owner } = await joined({
      store: (s) => {
        const failing = failingStore(s);
        fail = failing.fail;
        return failing.store;
      },
    });

    fail.next = true;
    await expect(owner.removeDevice(macbook.deviceId)).rejects.toThrow(
      'The disk is full.',
    );
    expect(world.server.debug.calls('DeleteDevice')).toBe(0);
  });

  test('while the trusted list is being written: a new join request from it waits as a new device, with no key', async () => {
    let gated: ReturnType<typeof gatedStore> | undefined;
    const { world, macbook, owner, device, net } = await joined({
      store: (s) => {
        gated = gatedStore(s);
        return gated.store;
      },
    });
    const gate = gated!.gate;

    gate.hold = true;
    const removing = owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(gate.held).toBe(true));
    // Still on the account and still trusting Mango, Work MacBook asks to
    // join a clipboard Mango starts now.
    const later = await owner.startClipboard([]);
    await expectWaitsAsNew(world, owner, device, later, true);
    expect(world.server.debug.calls('DeleteDevice')).toBe(0);

    gate.release();
    await removing;
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    await expectNoKeyFor(world, owner, later, net);
    await expectWaitsAsNew(world, owner, device, later, true);
  });
});

describe('a device removed from another device', () => {
  test('joined in a clipboard this tab owns: off the trusted list here, but still a member that gets keys', async () => {
    const { world, mango, macbook, owner, device, id, net } = await joined();
    const desk = await startDevice(world, await prepareDevice('Desk'));

    await desk.removeDevice(macbook.deviceId);
    await vi.waitFor(async () =>
      expect((await mango.stored()).trusted).toEqual([]),
    );
    await expectStillMember(world, owner, device, id, net);
  });

  test('never listed in this tab, joined in a clipboard it owns: off the trusted list here, but still a member that gets keys', async () => {
    const { world, mango, macbook, owner, device, id, net } = await joined({
      unlisted: true,
    });
    expect(owner.getState().myDevices).toEqual([]);
    const desk = await startDevice(world, await prepareDevice('Desk'));

    await desk.removeDevice(macbook.deviceId);
    await vi.waitFor(() =>
      expect(owner.getState().myDevices.map((d) => d.id)).toContain(
        mango.deviceId,
      ),
    );
    await vi.waitFor(async () =>
      expect((await mango.stored()).trusted).toEqual([]),
    );
    await expectStillMember(world, owner, device, id, net);
  });

  test('while the trusted list here is being written: a new join request from it waits as a new device, with no key', async () => {
    let gated: ReturnType<typeof gatedStore> | undefined;
    const { world, macbook, owner, device, net } = await joined({
      store: (s) => {
        gated = gatedStore(s);
        return gated.store;
      },
    });
    const gate = gated!.gate;
    const desk = await startDevice(world, await prepareDevice('Desk'));

    gate.hold = true;
    await desk.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(gate.held).toBe(true));
    // No longer listed, so no key to make a check code with.
    const later = await owner.startClipboard([]);
    await expectWaitsAsNew(world, owner, device, later, false);

    gate.release();
    await expectNoKeyFor(world, owner, later, net);
    await expectWaitsAsNew(world, owner, device, later, false);
  });

  test('a trusted device removed while this tab was closed: untrusted once the account lists this device without it', async () => {
    const world = createTestWorld();
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [macbook]);
    // Work MacBook registers, then logs out: its device is deleted.
    const gone = await startDevice(world, macbook);
    await gone.logout();
    gone.stop();

    // Not through startDevice, which would register Work MacBook again.
    const owner = await world.device({
      user: SAM,
      name: mango.name,
      store: mango.store,
    });
    await vi.waitFor(() =>
      expect(owner.getState().myDevices.map((d) => d.id)).toEqual([
        mango.deviceId,
      ]),
    );
    await vi.waitFor(async () =>
      expect((await mango.stored()).trusted).toEqual([]),
    );
  });
});
