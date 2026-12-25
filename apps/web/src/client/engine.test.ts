import { durationMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { PRESENCE_TTL } from '@clipboard/config';
import {
  AccessError_Reason,
  AccessErrorSchema,
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Tier,
} from '@clipboard/proto-gen';
import { remainingMs } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  DEFAULT_IP,
  streamLasts,
} from '../mock/testing/world';
import { clipboardOf, rejection } from './testing/engine';
import type { ClosedClipboard } from './types';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const MiB = 1024n * 1024n;

function idleExpiryMs(c: Clipboard): number {
  if (!c.idleExpiresAt) {
    throw new Error('no idle_expires_at');
  }
  return timestampMs(c.idleExpiresAt);
}

async function twoDevices(world = createTestWorld()) {
  const mango = await world.device({ name: 'Mango' });
  const kiwi = await world.device({ name: 'Kiwi' });
  await vi.waitFor(() => {
    expect(mango.getState().connection).toBe('open');
    expect(kiwi.getState().connection).toBe('open');
  });
  return { world, mango, kiwi };
}

describe('stream and presence', () => {
  test('connects, gets the anonymous limits and sees the other device nearby', async () => {
    const { mango, kiwi } = await twoDevices();
    expect(mango.getState().self.name).toBe('Mango');
    // The suggested hosted values in docs/configuration.md (sizes in powers of 1024).
    expect(mango.getState().limits).toMatchObject({
      maxItemSize: 10n * MiB,
      maxClipboards: 1,
      clipboardMaxDevices: 3,
      createDisabled: false,
    });
    expect(mango.getState().blocked).toBe(false);
    expect(mango.getState().createDisabled).toBe(false);
    await vi.waitFor(() => {
      expect(mango.getState().nearby.map((d) => d.id)).toEqual([
        kiwi.getState().self.deviceId,
      ]);
      expect(kiwi.getState().nearby.map((d) => d.id)).toEqual([
        mango.getState().self.deviceId,
      ]);
    });
    expect(mango.getState().nearby[0]?.info?.name).toBe('Kiwi');
  });

  test('a device that stops leaves the nearby list', async () => {
    const { mango, kiwi } = await twoDevices();
    await vi.waitFor(() => expect(mango.getState().nearby).toHaveLength(1));
    kiwi.stop();
    expect(kiwi.getState().connection).toBe('stopped');
    await vi.waitFor(() => expect(mango.getState().nearby).toEqual([]));
  });

  test('answers a ping, naming its stream', async () => {
    const world = createTestWorld();
    const answers: unknown[] = [];
    const subscribed: unknown[] = [];
    const mango = await world.device({
      name: 'Mango',
      intercept: (next) => async (req) => {
        if (req.method.name === 'Subscribe') {
          return next({
            ...req,
            message: (async function* () {
              for await (const m of req.message as AsyncIterable<never>) {
                subscribed.push(m);
                yield m;
              }
            })(),
          } as typeof req);
        }
        if (req.method.name === 'AnswerPing') {
          answers.push(req.message);
        }
        return next(req);
      },
    });
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
    expect(subscribed).toMatchObject([{ answersPings: true }]);
    const { id } = world.server.debug.streams()[0]!;
    world.server.debug.ping(id, 7);
    await vi.waitFor(() =>
      expect(answers).toMatchObject([{ streamId: id, number: 7 }]),
    );
    expect(mango.getState().connection).toBe('open');
  });

  test('a device on another network is not nearby', async () => {
    const world = createTestWorld();
    const mango = await world.device({ name: 'Mango' });
    const plum = await world.device({ name: 'Plum', ip: '198.51.100.7' });
    const kiwi = await world.device({ name: 'Kiwi' });
    await vi.waitFor(() =>
      expect(mango.getState().nearby.map((d) => d.id)).toEqual([
        kiwi.getState().self.deviceId,
      ]),
    );
    expect(plum.getState().nearby).toEqual([]);
  });

  test('a logged-in device gets the limits of its tier', async () => {
    const world = createTestWorld();
    const sam = await world.device({
      name: 'Mango',
      user: { id: 'sam', name: 'Sam', tier: Tier.FREE },
    });
    await vi.waitFor(() =>
      expect(sam.getState().limits).toMatchObject({
        maxItemSize: 100n * MiB,
        maxClipboards: 10,
        clipboardMaxDevices: 10,
      }),
    );
    expect(sam.getState().user?.name).toBe('Sam');
  });
});

describe('a clipboard and its owner', () => {
  test('startClipboard makes this tab the owner, with a code and the idle TTL', async () => {
    const { mango } = await twoDevices();
    const id = await mango.startClipboard([]);
    const c = clipboardOf(mango, id);
    expect(c.role).toBe('owner');
    expect(c.clipboard.state).toBe(Clipboard_State.OPEN);
    expect(c.clipboard.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(c.idleTtlMs).toBe(10 * MINUTE);
    expect(c.localOnly).toBe(false);
    expect(c.log).toEqual([]);
    expect(mango.getState().clipboards).toHaveLength(1);
  });

  test('extend moves idle_expires_at to a full idle TTL from now', async () => {
    const { world, mango } = await twoDevices();
    const id = await mango.startClipboard([]);
    const before = idleExpiryMs(clipboardOf(mango, id).clipboard);
    await world.clock.advance(3 * MINUTE);
    await mango.extend(id);
    await vi.waitFor(() =>
      expect(idleExpiryMs(clipboardOf(mango, id).clipboard)).toBe(
        before + 3 * MINUTE,
      ),
    );
  });

  test('newCode changes the code and keeps the id', async () => {
    const { mango } = await twoDevices();
    const id = await mango.startClipboard([]);
    const code = clipboardOf(mango, id).clipboard.code;
    await mango.newCode(id);
    await vi.waitFor(() =>
      expect(clipboardOf(mango, id).clipboard.code).not.toBe(code),
    );
    expect(clipboardOf(mango, id).clipboard.code).toMatch(/^[0-9A-Z]{6}$/);
    expect(clipboardOf(mango, id).log.map((e) => e.kind)).toEqual(['new-code']);
  });

  test('close closes it by owner: it goes with its log, and the UI learns why', async () => {
    const { mango } = await twoDevices();
    const closed: ClosedClipboard[] = [];
    mango.onClosed((c) => closed.push(c));
    const id = await mango.startClipboard([]);
    await mango.newCode(id);
    await vi.waitFor(() => expect(clipboardOf(mango, id).log).toHaveLength(1));
    await mango.close(id);
    await vi.waitFor(() => expect(mango.getState().clipboards).toEqual([]));
    expect(closed).toEqual([{ id, reason: Clipboard_CloseReason.BY_OWNER }]);
  });

  test('an onClosed listener that throws breaks nothing: the next is told, the stream and its snapshots go on', async () => {
    const { world, mango } = await twoDevices();
    const closed: ClosedClipboard[] = [];
    mango.onClosed(() => {
      throw new Error('A broken listener.');
    });
    mango.onClosed((c) => closed.push(c));
    const subscribes = world.server.debug.calls('Subscribe');
    const id = await mango.startClipboard([]);
    await mango.close(id);
    await vi.waitFor(() => expect(mango.getState().clipboards).toEqual([]));
    expect(closed).toEqual([{ id, reason: Clipboard_CloseReason.BY_OWNER }]);

    // The same stream, and what it sends next is taken.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(mango.getState().connection).toBe('open');
    expect(world.server.debug.calls('Subscribe')).toBe(subscribes);
    const next = await mango.startClipboard([]);
    const code = clipboardOf(mango, next).clipboard.code;
    await mango.newCode(next);
    await vi.waitFor(() =>
      expect(clipboardOf(mango, next).clipboard.code).not.toBe(code),
    );
  });

  test('a second clipboard while anonymous is refused with CLIPBOARD_LIMIT', async () => {
    const { mango } = await twoDevices();
    await mango.startClipboard([]);
    const err = await rejection(mango.startClipboard([]));
    expect(err.findDetails(ClipboardErrorSchema)[0]?.reason).toBe(
      ClipboardError_Reason.CLIPBOARD_LIMIT,
    );
    expect(mango.getState().clipboards).toHaveLength(1);
  });

  test('it closes on the idle TTL, and only when the server says so', async () => {
    const { world, mango } = await twoDevices();
    const closed: ClosedClipboard[] = [];
    mango.onClosed((c) => closed.push(c));
    const id = await mango.startClipboard([]);
    await world.clock.advance(10 * MINUTE - SECOND);
    expect(clipboardOf(mango, id).clipboard.state).toBe(Clipboard_State.OPEN);

    // The server closes it at 10:00, but its event is held back: the
    // countdown says 0 and the engine still shows it open.
    world.server.debug.holdEvents(true);
    await world.clock.advance(SECOND);
    const held = clipboardOf(mango, id).clipboard;
    expect(remainingMs(world.clock.now(), held)).toBe(0);
    expect(held.state).toBe(Clipboard_State.OPEN);

    expect(closed).toEqual([]);

    world.server.debug.holdEvents(false);
    await vi.waitFor(() => expect(mango.getState().clipboards).toEqual([]));
    expect(closed).toEqual([{ id, reason: Clipboard_CloseReason.IDLE }]);
  });

  test('leave as the owner, alone, closes it and drops it', async () => {
    const { world, mango } = await twoDevices();
    const seen: Clipboard[] = [];
    world.server.on('clipboard', (c) => seen.push(c));
    const id = await mango.startClipboard([]);
    await mango.leave(id);
    expect(mango.getState().clipboards).toEqual([]);
    expect(seen.at(-1)?.id).toBe(id);
    expect(seen.at(-1)?.state).toBe(Clipboard_State.CLOSED);
    expect(seen.at(-1)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
    // Now it can start another one.
    await mango.startClipboard([]);
  });
});

describe('reconnecting', () => {
  test('a dropped stream reconnects at once with previous_stream_id and keeps the clipboard', async () => {
    const { world, mango } = await twoDevices();
    const deviceId = mango.getState().self.deviceId;
    const id = await mango.startClipboard([]);
    await mango.newCode(id);
    await vi.waitFor(() => expect(clipboardOf(mango, id).log).toHaveLength(1));
    const before = clipboardOf(mango, id);
    const [old] = world.server.debug.streams(deviceId);
    if (!old) {
      throw new Error('no stream');
    }
    await streamLasts(world, mango);

    // It stayed open a heartbeat interval, so no time passes: "The tab
    // reconnects at once".
    world.server.debug.dropStream(old.id);
    await vi.waitFor(() => {
      const streams = world.server.debug.streams(deviceId);
      expect(streams).toHaveLength(1);
      expect(streams[0]?.previousStreamId).toBe(old.id);
      expect(mango.getState().connection).toBe('open');
    });
    await vi.waitFor(() =>
      expect(clipboardOf(mango, id).clipboard).not.toBe(before.clipboard),
    );
    const after = clipboardOf(mango, id);
    expect(after.role).toBe('owner');
    expect(after.idleTtlMs).toBe(10 * MINUTE);
    // The same snapshot again adds nothing to the log.
    expect(after.log).toEqual(before.log);
    // The server moved the clipboard to the new stream: owner calls work.
    await mango.extend(id);
  });

  test('a reconnect that fails backs off 1 s, then 2 s, before it opens', async () => {
    const net = { offline: false, attempts: 0 };
    const world = createTestWorld();
    const mango = await world.device({
      name: 'Mango',
      intercept: (next) => (req) => {
        if (req.method.name !== 'Subscribe') {
          return next(req);
        }
        net.attempts++;
        if (!net.offline) {
          return next(req);
        }
        return Promise.reject(new ConnectError('Offline.', Code.Unavailable));
      },
    });
    const deviceId = mango.getState().self.deviceId;
    const [old] = world.server.debug.streams(deviceId);
    await streamLasts(world, mango);
    net.offline = true;
    world.server.debug.dropStream(old?.id ?? '');
    // The reconnect at once fails.
    await vi.waitFor(() => expect(net.attempts).toBe(2));
    await world.clock.advance(SECOND - 1);
    expect(net.attempts).toBe(2);
    await world.clock.advance(1);
    await vi.waitFor(() => expect(net.attempts).toBe(3));
    net.offline = false;
    await world.clock.advance(2 * SECOND - 1);
    expect(mango.getState().connection).toBe('reconnecting');
    await world.clock.advance(1);
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
    expect(net.attempts).toBe(4);
  });

  test('a stream silent for 60 seconds is reopened, at once', async () => {
    const { world, mango } = await twoDevices();
    world.server.debug.pauseHeartbeats(true);
    await world.clock.advance(59 * SECOND);
    expect(mango.getState().connection).toBe('open');
    // Two devices opened one stream each.
    expect(world.server.debug.calls('Subscribe')).toBe(2);
    await world.clock.advance(SECOND);
    // Then Mango opened another, with no back-off.
    await vi.waitFor(() =>
      expect(world.server.debug.calls('Subscribe')).toBe(3),
    );
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
  });

  test('a presence TTL of 3 minutes from Limits: no reopen after 60 seconds of silence', async () => {
    // One device, so no other device's presence breaks the silence.
    const world = createTestWorld({ presenceTtlMs: 3 * MINUTE });
    const mango = await world.device({ name: 'Mango' });
    await vi.waitFor(() => {
      const ttl = mango.getState().limits?.presenceTtl;
      expect(ttl && durationMs(ttl)).toBe(3 * MINUTE);
    });
    // Heartbeats a minute apart keep it open.
    await world.clock.advance(5 * MINUTE);
    expect(mango.getState().connection).toBe('open');
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    // Silent: open well past 60 seconds, reopened after 3 minutes.
    world.server.debug.pauseHeartbeats(true);
    await world.clock.advance(3 * MINUTE - SECOND);
    expect(mango.getState().connection).toBe('open');
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    await world.clock.advance(SECOND);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('Subscribe')).toBe(2),
    );
  });

  test('before the first Limits arrives, the silence check uses the default PRESENCE_TTL', async () => {
    const world = createTestWorld({ presenceTtlMs: 3 * MINUTE });
    // Nothing reaches the tab, not even Connected or Limits.
    world.server.debug.holdEvents(true);
    const started = world.device({ name: 'Mango' });
    await vi.waitFor(() =>
      expect(world.server.debug.calls('Subscribe')).toBe(1),
    );
    await world.clock.advance(PRESENCE_TTL - 1);
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    // Taken as dead at PRESENCE_TTL, then opened again after the first back-off.
    await world.clock.advance(1);
    const mango = await started;
    expect(mango.getState().connection).toBe('reconnecting');
    await world.clock.advance(SECOND);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('Subscribe')).toBe(2),
    );
    world.server.debug.holdEvents(false);
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
  });

  test('heartbeats keep a quiet stream open', async () => {
    const { world, mango } = await twoDevices();
    await world.clock.advance(5 * MINUTE);
    expect(mango.getState().connection).toBe('open');
    expect(world.server.debug.calls('Subscribe')).toBe(2);
  });
});

describe('too many streams on this IP', () => {
  test('the engine says the network is busy, keeps backing off, and opens once there is room', async () => {
    const world = createTestWorld();
    world.server.debug.setStreamsFull(DEFAULT_IP, true);
    const mango = await world.device({ name: 'Mango' });
    expect(mango.getState().connection).toBe('busy');
    expect(mango.getState().blocked).toBe(false);
    // Tried again and again (the back-off steps are the stream runner's).
    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(world.server.debug.calls('Subscribe')).toBe(3);
    });
    expect(mango.getState().connection).toBe('busy');

    world.server.debug.setStreamsFull(DEFAULT_IP, false);
    await vi.waitFor(async () => {
      await world.clock.advance(SECOND);
      expect(mango.getState().connection).toBe('open');
    });
  });

  test('another network still opens streams', async () => {
    const world = createTestWorld();
    world.server.debug.setStreamsFull(DEFAULT_IP, true);
    const plum = await world.device({ name: 'Plum', ip: '198.51.100.7' });
    expect(plum.getState().connection).toBe('open');
  });
});

describe('operator switches', () => {
  test('a blocked network stops the engine, with no reconnect', async () => {
    const world = createTestWorld({ blocked: true });
    const mango = await world.device({ name: 'Mango' });
    await vi.waitFor(() => expect(mango.getState().blocked).toBe(true));
    expect(mango.getState().connection).toBe('stopped');
    await world.clock.advance(5 * MINUTE);
    expect(world.server.debug.calls('Subscribe')).toBe(1);
    expect(mango.getState().connection).toBe('stopped');
  });

  test('createDisabled comes from Limits, and creating is refused', async () => {
    const world = createTestWorld({ createDisabled: true });
    const mango = await world.device({ name: 'Mango' });
    await vi.waitFor(() => expect(mango.getState().createDisabled).toBe(true));
    expect(mango.getState().limits?.createDisabled).toBe(true);
    const err = await rejection(mango.startClipboard([]));
    expect(err.findDetails(AccessErrorSchema)[0]?.reason).toBe(
      AccessError_Reason.LOGIN_REQUIRED,
    );
  });
});

describe('leaving on unload', () => {
  test('leaveAllOnUnload sends one LeaveClipboards through the keepalive transport', async () => {
    const { world, mango } = await twoDevices();
    const seen: Clipboard[] = [];
    world.server.on('clipboard', (c) => seen.push(c));
    const id = await mango.startClipboard([]);
    mango.leaveAllOnUnload();
    await vi.waitFor(() =>
      expect(world.server.debug.calls('LeaveClipboards')).toBe(1),
    );
    expect(world.keepalive.calls).toEqual(['LeaveClipboards']);
    await vi.waitFor(() =>
      expect(seen.at(-1)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT),
    );
    expect(seen.at(-1)?.id).toBe(id);
  });

  test('in no clipboard, it still tells the API: the others see it go', async () => {
    const { world, mango, kiwi } = await twoDevices();
    await vi.waitFor(() => expect(kiwi.getState().nearby).toHaveLength(1));
    mango.leaveAllOnUnload();
    await vi.waitFor(() => expect(kiwi.getState().nearby).toEqual([]));
    expect(world.keepalive.calls).toEqual(['LeaveClipboards']);
  });

  test('leaving a clipboard keeps the device online', async () => {
    const { mango, kiwi } = await twoDevices();
    await vi.waitFor(() => expect(kiwi.getState().nearby).toHaveLength(1));
    const id = await mango.startClipboard([]);
    await mango.leave(id);
    expect(kiwi.getState().nearby).toHaveLength(1);
  });
});
