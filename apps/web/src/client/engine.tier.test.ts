import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  Event_LimitsSchema,
  MemberState,
  Tier,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, streamLasts } from '../mock/testing/world';
import { createMemoryDeviceStore } from './identity';
import { clipboardOf } from './testing/engine';

/*
 * When the API stops counting a tab's clipboards the way it did: a reconnect
 * that names more than its tier allows, and cards the tab isn't in.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const SAM = { id: 'sam', name: 'Sam', tier: Tier.FREE };

const limits = (maxClipboards: number) =>
  create(Event_LimitsSchema, {
    maxItemSize: 1024n * 1024n,
    clipboardMaxDevices: 3,
    maxClipboards,
  });

describe('a reconnect the API refuses for naming too many clipboards', () => {
  test('falls back to a fresh stream once, and drops what it can no longer name', async () => {
    const tiers = { anonymous: limits(2), free: limits(10), paid: limits(10) };
    const world = createTestWorld({ limits: tiers });
    const mango = await world.device({ name: 'Mango' });
    const deviceId = mango.getState().self.deviceId;
    const a = await mango.startClipboard([]);
    const b = await mango.startClipboard([]);
    // The tier allows fewer now (as after a login ends): the reconnect names
    // two clipboards where one is allowed.
    tiers.anonymous.maxClipboards = 1;
    const [old] = world.server.debug.streams(deviceId);
    world.server.debug.dropStream(old?.id ?? '');
    await vi.waitFor(() =>
      expect(mango.getState().connection).toBe('reconnecting'),
    );

    // The refusal comes back on its own time: a second at a time, until open.
    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(mango.getState().connection).toBe('open');
    });
    // The first stream, the refused reconnect, then a fresh stream.
    expect(world.server.debug.calls('Subscribe')).toBe(3);
    const [fresh] = world.server.debug.streams(deviceId);
    expect(fresh?.previousStreamId).toBeUndefined();
    expect(mango.getState().limits?.maxClipboards).toBe(1);
    // No stream can carry them for this tab any more.
    expect(mango.getState().clipboards.map((c) => c.clipboard.id)).toEqual(
      expect.not.arrayContaining([a, b]),
    );

    // It stays: nothing is retried.
    await world.clock.advance(2 * MINUTE);
    expect(world.server.debug.calls('Subscribe')).toBe(3);
    expect(mango.getState().connection).toBe('open');
    // And it can start one again.
    await mango.startClipboard([]);
  });

  test('leaves the clipboards it gives up, naming the stream that held them', async () => {
    const tiers = { anonymous: limits(2), free: limits(10), paid: limits(10) };
    const world = createTestWorld({ limits: tiers });
    const mango = await world.device({ name: 'Mango' });
    const deviceId = mango.getState().self.deviceId;
    const a = await mango.startClipboard([]);
    const b = await mango.startClipboard([]);
    const closed = new Map<string, Clipboard>();
    world.server.on('clipboard', (c) => {
      if (c.state === Clipboard_State.CLOSED) {
        closed.set(c.id, c);
      }
    });
    tiers.anonymous.maxClipboards = 1;
    const [old] = world.server.debug.streams(deviceId);
    await streamLasts(world, mango);
    world.server.debug.dropStream(old?.id ?? '');
    // The reconnect, at once, is refused.
    await vi.waitFor(() =>
      expect(world.server.debug.calls('Subscribe')).toBe(2),
    );
    expect(world.server.debug.calls('LeaveClipboards')).toBe(0);

    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(mango.getState().connection).toBe('open');
    });
    // Left, as a tab going away leaves: alone in them, they close. One call
    // each, as the tier allows one now.
    await vi.waitFor(() => {
      expect(closed.get(a)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
      expect(closed.get(b)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
    });
    expect(world.server.debug.calls('LeaveClipboards')).toBe(2);
  });
});

describe('leave', () => {
  /** A network the device's stream can lose, and get back. */
  function offlineSwitch() {
    const net = { offline: false };
    const intercept: Interceptor = (next) => (req) => {
      if (net.offline && req.method.name === 'Subscribe') {
        return Promise.reject(new ConnectError('Offline.', Code.Unavailable));
      }
      return next(req);
    };
    return { net, intercept };
  }

  test('on a card this tab is not in is refused, and the card keeps coming', async () => {
    const world = createTestWorld();
    const { net, intercept } = offlineSwitch();
    const owner = await world.device({ name: 'Mango', user: SAM, intercept });
    const id = await owner.startClipboard([]);
    // The owner device goes offline: its other device can't join meanwhile.
    net.offline = true;
    const ownerId = owner.getState().self.deviceId;
    const [s] = world.server.debug.streams(ownerId);
    world.server.debug.dropStream(s?.id ?? '');
    const other = await world.device({ name: 'Kiwi', user: SAM });
    await vi.waitFor(() =>
      expect(clipboardOf(other, id).clipboard.ownerState).toBe(
        MemberState.INACTIVE,
      ),
    );
    expect(clipboardOf(other, id).role).toBe('none');

    await expect(other.leave(id)).rejects.toThrow();
    expect(world.server.debug.calls('LeaveClipboards')).toBe(0);

    // Back online: the card still follows the clipboard.
    net.offline = false;
    await world.clock.advance(5 * SECOND);
    await vi.waitFor(() =>
      expect(clipboardOf(other, id).clipboard.ownerState).toBe(
        MemberState.ACTIVE,
      ),
    );
  });

  test('on another tab of the owner device is refused, and that card stays too', async () => {
    const world = createTestWorld();
    // Two tabs of one browser share its device store.
    const store = createMemoryDeviceStore();
    const owner = await world.device({ name: 'Mango', user: SAM, store });
    const id = await owner.startClipboard([]);
    const tab = await world.device({ name: 'Mango', user: SAM, store });
    await vi.waitFor(() => expect(clipboardOf(tab, id).role).toBe('other-tab'));

    await expect(tab.leave(id)).rejects.toThrow();
    expect(world.server.debug.calls('LeaveClipboards')).toBe(0);

    await owner.newCode(id);
    const code = clipboardOf(owner, id).clipboard.code;
    await vi.waitFor(() =>
      expect(clipboardOf(tab, id).clipboard.code).toBe(code),
    );
  });
});
