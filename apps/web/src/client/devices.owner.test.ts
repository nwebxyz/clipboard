import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  type AddItemKeysRequest,
  type CreateItemRequest,
  type Event,
  Item_State,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  prepareDevice,
  startDevice,
  trustEachOther,
} from '../mock/testing/devices.js';
import { createTestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { itemOf, lastMine, until } from './testing/items.js';
import { codesShown, reveals, rowOf } from './testing/joining.js';
import type { Engine, MemberView } from './types.js';

/*
 * The owner tab's checks on its own devices (docs/joining.md, "What each tab
 * checks itself"): a signature counts only against its own trusted list, a
 * device is trusted only under the ID it was answered for, and a device it
 * no longer trusts is never accepted by itself, whatever is in flight.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Refuses every call to `method`, as a dishonest or unreachable server. */
const refusing =
  (method: string): Interceptor =>
  (next) =>
  (req) =>
    req.method.name === method
      ? Promise.reject(new ConnectError('Refused.', Code.Unavailable))
      : next(req);

/** Sends a text and waits until the owner's tab has it READY. */
async function send(
  world: ReturnType<typeof createTestWorld>,
  owner: Engine,
  id: string,
  text: string,
) {
  await owner.addItems(id, [{ kind: 'text', text }]);
  const sent = lastMine(owner, id).item.id;
  await until(world.clock, () =>
    expect(itemOf(owner, id, sent)?.item.state).toBe(Item_State.READY),
  );
  return sent;
}

describe("the owner's own trusted list", () => {
  test('a device it does not trust shows the code, even signed with the key the account lists', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    // Work MacBook trusts Mango, so it signs; Mango doesn't trust it.
    const macbook = await prepareDevice('Work MacBook', [mango]);
    const owner = await startDevice(world, mango);
    const { sent, intercept } = reveals();
    const device = await startDevice(world, macbook, { intercept });
    const id = await owner.startClipboard([]);

    const { row, shown } = await codesShown(owner, device, id);
    expect(sent[0]).toHaveLength(64);
    expect(row).toMatchObject({ newDevice: true, checkCode: shown });
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);

    await owner.trustAndAccept(id, row.member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    expect((await mango.stored()).trusted).toEqual([macbook.trusted]);
  });

  test('an entry that later names another device is never trusted as that device', async () => {
    const world = createTestWorld();
    const desk = await prepareDevice('Desk');
    const macbook = await prepareDevice('Work MacBook');
    const mango = await prepareDevice('Mango', [desk]);
    const owner = await startDevice(world, mango);
    const device = await startDevice(world, macbook);
    const id = await owner.startClipboard([]);
    const { row } = await codesShown(owner, device, id);

    // Every state the row is shown in once it names Desk.
    const now = () =>
      clipboardOf(owner, id).members.find((m) => m.member.id === row.member.id);
    const shown: MemberView[] = [];
    const stop = owner.subscribe(() => {
      const r = now();
      if (r?.member.deviceId === desk.deviceId) shown.push(r);
    });
    // The server says the entry is Desk's, a device Mango trusts.
    world.server.debug.patchMember(id, row.member.id, {
      deviceId: desk.deviceId,
    });
    await vi.waitFor(() => {
      expect(now()?.member.deviceId).toBe(desk.deviceId);
      expect(now()?.warning).toBe('key-changed');
    });
    await expect(owner.trustAndAccept(id, row.member.id)).rejects.toMatchObject(
      { reason: 'device-changed' },
    );
    expect((await mango.stored()).trusted).toEqual([desk.trusted]);
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
    stop();
    // Never shown as trusted, nor with a code, in any state.
    expect(shown.length).toBeGreaterThan(0);
    for (const r of shown) {
      expect(r).toMatchObject({ newDevice: true, warning: 'key-changed' });
      expect(r.checkCode).toBeUndefined();
    }
  });
});

describe('removing a device', () => {
  test('untrusts it first: with DeleteDevice refused, it is still not accepted by itself', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    const owner = await startDevice(world, mango, {
      intercept: refusing('DeleteDevice'),
    });
    const device = await startDevice(world, macbook);
    await vi.waitFor(() =>
      expect(
        owner.getState().myDevices.some((d) => d.id === macbook.deviceId),
      ).toBe(true),
    );

    await expect(owner.removeDevice(macbook.deviceId)).rejects.toThrow();
    expect((await mango.stored()).trusted).toEqual([]);
    // Still listed, and still signing (it trusts Mango): now a code to compare.
    const id = await owner.startClipboard([]);
    const { row, shown } = await codesShown(owner, device, id);
    expect(row).toMatchObject({ newDevice: true, checkCode: shown });
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('while its acceptance waits for the stream: no AcceptJoin goes out', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    // Mango's stream ends right after the snapshot with the device's key,
    // and stays down until the test says.
    const net = { cut: false, offline: false };
    async function* cut(events: AsyncIterable<Event>) {
      for await (const e of events) {
        yield e;
        const c = e.event.case === 'clipboard' ? e.event.value : undefined;
        if (net.cut && c?.members.some((m) => m.publicKey.length > 0)) {
          net.cut = false;
          net.offline = true;
          throw new ConnectError('Dropped.', Code.Unavailable);
        }
      }
    }
    const intercept: Interceptor = (next) => async (req) => {
      if (net.offline && req.method.name === 'Subscribe') {
        throw new ConnectError('Offline.', Code.Unavailable);
      }
      const res = await next(req);
      if (!res.stream) return res;
      return { ...res, message: cut(res.message as AsyncIterable<Event>) };
    };
    const owner = await startDevice(world, mango, { intercept });
    await startDevice(world, macbook);
    net.cut = true;
    await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(owner.getState().connection).toBe('reconnecting'),
    );

    await owner.removeDevice(macbook.deviceId);
    net.offline = false;
    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(owner.getState().connection).toBe('open');
    });
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('takes it out of the clipboards this tab owns: no key for its next item', async () => {
    const world = createTestWorld();
    const mango = await prepareDevice('Mango');
    const macbook = await prepareDevice('Work MacBook');
    await trustEachOther(mango, macbook);
    // Who each item the owner sends carries keys for.
    const keysFor: string[] = [];
    const intercept: Interceptor = (next) => (req) => {
      if (req.method.name === 'CreateItem') {
        const msg = req.message as CreateItemRequest;
        keysFor.push(...msg.keys.map((k) => k.memberId ?? 'owner'));
      } else if (req.method.name === 'AddItemKeys') {
        keysFor.push((req.message as AddItemKeysRequest).memberId);
      }
      return next(req);
    };
    const owner = await startDevice(world, mango, { intercept });
    const device = await startDevice(world, macbook);
    const id = await owner.startClipboard([]);
    await vi.waitFor(() =>
      expect(clipboardOf(device, id).join?.phase).toBe('joined'),
    );
    const memberId = rowOf(owner, id, device).member.id;
    await send(world, owner, id, 'before');
    expect(keysFor).toEqual([memberId]);

    keysFor.length = 0;
    await owner.removeDevice(macbook.deviceId);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RemoveMember')).toBe(1),
    );
    const later = await send(world, owner, id, 'after');
    await world.clock.advance(5 * SECOND);
    expect(keysFor).toEqual([]);
    expect(itemOf(owner, id, later)?.item.readers).toEqual([]);
  });
});
