import { clone, create } from '@bufbuild/protobuf';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  type AddItemKeysRequest,
  ClipboardSchema,
  type CreateItemRequest,
  type Event,
  EventSchema,
  Item_State,
  Member_Status,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  prepareDevice,
  registerTrusted,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices.js';
import { createTestWorld, SAM, type TestWorld } from '../mock/testing/world.js';
import type { DeviceStore } from './identity.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, lastMine, until } from './testing/items.js';
import { codesShown, deviceIdOf, rowOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * A device removed from the account leaves the clipboards this tab owns
 * (docs/devices.md, "Logging in and out"): its entries count as removed at
 * once, whatever the snapshot shows or the API answers, so no key for a later
 * item goes to it. Removed here or from another device.
 */

const SECOND = 1000;

/**
 * The owner's network: who each item it sends carries keys for, the calls it
 * tried, methods it refuses, and members of a device it hides from snapshots.
 */
function ownerNet() {
  const net = {
    keysFor: [] as string[],
    tried: [] as string[],
    refuse: new Set<string>(),
    hide: undefined as string | undefined,
    intercept: undefined as unknown as Interceptor,
  };
  async function* filter(events: AsyncIterable<Event>) {
    for await (const e of events) {
      if (net.hide === undefined || e.event.case !== 'clipboard') {
        yield e;
        continue;
      }
      const value = clone(ClipboardSchema, e.event.value);
      value.members = value.members.filter((m) => m.deviceId !== net.hide);
      yield create(EventSchema, { event: { case: 'clipboard', value } });
    }
  }
  net.intercept = (next) => async (req) => {
    const method = req.method.name;
    net.tried.push(method);
    if (method === 'CreateItem') {
      const msg = req.message as CreateItemRequest;
      net.keysFor.push(...msg.keys.map((k) => k.memberId ?? 'owner'));
    } else if (method === 'AddItemKeys') {
      net.keysFor.push((req.message as AddItemKeysRequest).memberId);
    }
    if (net.refuse.has(method)) {
      throw new ConnectError('Refused.', Code.Unavailable);
    }
    const res = await next(req);
    if (!res.stream) return res;
    return { ...res, message: filter(res.message as AsyncIterable<Event>) };
  };
  return net;
}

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
      if (!fail.next) return store.update(fn);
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
 * `wrapStore` stands in for Mango's store.
 */
async function joined(wrapStore: (s: DeviceStore) => DeviceStore = (s) => s) {
  const world = createTestWorld();
  const mango = await prepareDevice('Mango');
  const macbook = await prepareDevice('Work MacBook');
  await trustEachOther(mango, macbook);
  const net = ownerNet();
  await registerTrusted(world, mango.store);
  const owner = await world.device({
    user: SAM,
    name: mango.name,
    store: wrapStore(mango.store),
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

/** No key went to the removed device for a later item. */
async function expectNoKeyFor(
  world: TestWorld,
  owner: Engine,
  id: string,
  net: ReturnType<typeof ownerNet>,
) {
  const later = await send(world, owner, id, 'after');
  await world.clock.advance(5 * SECOND);
  expect(net.keysFor).toEqual([]);
  expect(itemOf(owner, id, later)?.item.readers).toEqual([]);
}

describe('removing a device from the clipboards this tab owns', () => {
  test('removed here: RemoveMember lands, the entry is REMOVED, and no key for its next item', async () => {
    const { world, macbook, owner, device, id, net } = await joined();

    await owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RemoveMember')).toBe(1),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(
        Member_Status.REMOVED,
      ),
    );
    await expectNoKeyFor(world, owner, id, net);
  });

  test('removed here while the trusted list cannot be written: out of the clipboards all the same', async () => {
    let fail = { next: false };
    const { world, macbook, owner, device, id, net } = await joined((s) => {
      const failing = failingStore(s);
      fail = failing.fail;
      return failing.store;
    });

    fail.next = true;
    await expect(owner.removeDevice(macbook.deviceId)).rejects.toThrow(
      'The disk is full.',
    );
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RemoveMember')).toBe(1),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(
        Member_Status.REMOVED,
      ),
    );
    await expectNoKeyFor(world, owner, id, net);
  });

  test('removed here while the trusted list is being written: a clipboard it asks to join meanwhile gets no key either', async () => {
    let gated: ReturnType<typeof gatedStore> | undefined;
    const { world, macbook, owner, device, net } = await joined((s) => {
      gated = gatedStore(s);
      return gated.store;
    });
    const gate = gated!.gate;

    gate.hold = true;
    const removing = owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(gate.held).toBe(true));
    // Still on the account and still trusting Mango, Work MacBook asks to
    // join a clipboard Mango starts now.
    const later = await owner.startClipboard([]);
    // Its key revealed, signed: what Mango would accept from a trusted device.
    await until(world.clock, () =>
      expect(rowOf(owner, later, device).member.publicKey).toHaveLength(32),
    );
    await world.clock.advance(2 * SECOND);
    expect(rowOf(owner, later, device).member.status).toBe(
      Member_Status.PENDING,
    );
    expect(clipboardOf(device, later).join?.phase).not.toBe('joined');

    gate.release();
    await removing;
    await until(world.clock, () =>
      expect(rowOf(owner, later, device).member.status).not.toBe(
        Member_Status.PENDING,
      ),
    );
    expect(rowOf(owner, later, device).member.status).not.toBe(
      Member_Status.JOINED,
    );
    expect(clipboardOf(device, later).join?.phase).not.toBe('joined');
    await expectNoKeyFor(world, owner, later, net);
  });

  test('revoked at once: with RemoveMember refused, no key for its next item', async () => {
    const { world, macbook, owner, id, net } = await joined();
    net.refuse.add('RemoveMember');

    await owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(net.tried).toContain('RemoveMember'));
    expect(world.server.debug.calls('RemoveMember')).toBe(0);
    await expectNoKeyFor(world, owner, id, net);
  });

  test('hidden from the snapshot while removed, then shown joined again: still no key', async () => {
    const { world, macbook, owner, device, id, net } = await joined();
    const shown = () =>
      clipboardOf(owner, id).members.some(
        (m) => m.member.deviceId === deviceIdOf(device),
      );
    net.refuse.add('RemoveMember');
    net.hide = macbook.deviceId;
    await owner.extend(id);
    await vi.waitFor(() => expect(shown()).toBe(false));

    await owner.removeDevice(macbook.deviceId);
    net.hide = undefined;
    await owner.extend(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(Member_Status.JOINED),
    );
    expect(rowOf(owner, id, device).warning).toBe('not-approved');
    await expectNoKeyFor(world, owner, id, net);
  });

  test('a waiting request: turned down at once, with DeclineJoin asked, even while its acceptance is on its way', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    const net = ownerNet();
    // AcceptJoin held until the test lets it go.
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const hold: Interceptor = (next) => async (req) => {
      if (req.method.name === 'AcceptJoin') await held;
      return next(req);
    };
    const owner = await startDevice(world, mango, {
      intercept: (next) => net.intercept(hold(next)),
    });
    const device = await startDevice(world, macbook);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);
    net.refuse.add('DeclineJoin');

    const accepting = owner.trustAndAccept(id, row.member.id);
    await vi.waitFor(() => expect(net.tried).toContain('AcceptJoin'));
    await owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(net.tried).toContain('DeclineJoin'));
    letGo();
    await accepting;
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect(rowOf(owner, id, device).warning).toBe('not-approved');
    await expectNoKeyFor(world, owner, id, net);
  });

  test('removed from another device: untrusted here, and no key for its next item', async () => {
    const { world, mango, macbook, owner, device, id, net } = await joined();
    const desk = await startDevice(world, await prepareDevice('Desk'));

    await desk.removeDevice(macbook.deviceId);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RemoveMember')).toBe(1),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, device).member.status).toBe(
        Member_Status.REMOVED,
      ),
    );
    expect((await mango.stored()).trusted).toEqual([]);
    await expectNoKeyFor(world, owner, id, net);
  });

  test('removed from another device while the trusted list here is being written: a clipboard it asks to join meanwhile gets no key either', async () => {
    let gated: ReturnType<typeof gatedStore> | undefined;
    const { world, macbook, owner, device, net } = await joined((s) => {
      gated = gatedStore(s);
      return gated.store;
    });
    const gate = gated!.gate;
    const desk = await startDevice(world, await prepareDevice('Desk'));

    gate.hold = true;
    await desk.removeDevice(macbook.deviceId);
    await vi.waitFor(() => expect(gate.held).toBe(true));
    const later = await owner.startClipboard([]);
    await until(world.clock, () =>
      expect(rowOf(owner, later, device).member.publicKey).toHaveLength(32),
    );
    await world.clock.advance(2 * SECOND);
    expect(rowOf(owner, later, device).member.status).toBe(
      Member_Status.PENDING,
    );

    gate.release();
    await until(world.clock, () =>
      expect(rowOf(owner, later, device).member.status).not.toBe(
        Member_Status.PENDING,
      ),
    );
    expect(rowOf(owner, later, device).member.status).not.toBe(
      Member_Status.JOINED,
    );
    await expectNoKeyFor(world, owner, later, net);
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
