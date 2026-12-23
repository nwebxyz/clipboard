import { durationMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { Code } from '@connectrpc/connect';
import { PRESENCE_TTL, SUGGESTED_HOSTED_TIER_LIMITS } from '@clipboard/config';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
  type Event,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { rejection, setup } from '../testing/raw';
import { SAM } from '../user';

const MINUTE = 60_000;

describe('the mock server', () => {
  test('a call without a device secret is unauthenticated', async () => {
    const { device } = setup();
    const err = await rejection(
      device(null).clipboards.extendClipboard({ id: 'x', streamId: 'y' }),
    );
    expect(err.code).toBe(Code.Unauthenticated);
    expect(err.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.DEVICE_SECRET_INVALID,
    );
  });

  test('owner calls need the owner tab, an open clipboard and a known one', async () => {
    const { device } = setup();
    const owner = device();
    const tab = await owner.tab();
    const other = await owner.tab();
    const c = await owner.start(tab.streamId);

    // Another tab of the same browser is not the owner.
    const notOwner = await rejection(
      owner.clipboards.extendClipboard({ id: c.id, streamId: other.streamId }),
    );
    expect(notOwner.code).toBe(Code.PermissionDenied);
    // Another device can't name this tab's stream.
    const stranger = device();
    const notMine = await rejection(
      stranger.clipboards.extendClipboard({ id: c.id, streamId: tab.streamId }),
    );
    expect(notMine.code).toBe(Code.NotFound);
    const unknown = await rejection(
      owner.clipboards.extendClipboard({ id: 'nope', streamId: tab.streamId }),
    );
    expect(unknown.code).toBe(Code.NotFound);

    await owner.clipboards.closeClipboard({ id: c.id, streamId: tab.streamId });
    const closed = await rejection(
      owner.clipboards.createClipboardCode({
        id: c.id,
        streamId: tab.streamId,
      }),
    );
    expect(closed.code).toBe(Code.FailedPrecondition);
    expect(closed.findDetails(ClipboardErrorSchema)[0]?.reason).toBe(
      ClipboardError_Reason.CLOSED,
    );
  });

  test('Limits says what a login would allow, to an anonymous tab only', async () => {
    const { server, device } = setup();
    const limitsOf = (events: Event[]) => {
      const e = events[1]?.event;
      return e?.case === 'limits' ? e.value : undefined;
    };
    const { anonymous, free } = SUGGESTED_HOSTED_TIER_LIMITS;
    const out = limitsOf((await device().tab()).events);
    expect(out?.maxItemSize).toBe(BigInt(anonymous.maxItemSize));
    expect(out?.loginMaxItemSize).toBe(BigInt(free.maxItemSize));
    const sam = device(undefined, undefined, server.users.add(SAM));
    const loggedIn = limitsOf((await sam.tab()).events);
    expect(loggedIn?.maxItemSize).toBe(BigInt(free.maxItemSize));
    expect(loggedIn?.loginMaxItemSize).toBeUndefined();
  });

  test('Limits carries the presence TTL, and a heartbeat comes after a third of it', async () => {
    const limitsOf = (events: Event[]) => {
      const e = events[1]?.event;
      return e?.case === 'limits' ? e.value : undefined;
    };
    const heartbeats = (events: Event[]) =>
      events.filter((e) => e.event.case === 'heartbeat').length;

    // The default: PRESENCE_TTL (docs/devices.md).
    const plain = setup();
    const tab = await plain.device().tab();
    const ttl = limitsOf(tab.events)?.presenceTtl;
    expect(ttl && durationMs(ttl)).toBe(PRESENCE_TTL);

    // The mock's option: 3 minutes, so a heartbeat after 1 minute of quiet.
    const slow = setup({ presenceTtlMs: 3 * MINUTE });
    const slowTab = await slow.device().tab();
    const slowTtl = limitsOf(slowTab.events)?.presenceTtl;
    expect(slowTtl && durationMs(slowTtl)).toBe(3 * MINUTE);
    await slow.clock.advance(MINUTE - 1);
    expect(heartbeats(slowTab.events)).toBe(0);
    await slow.clock.advance(1);
    await vi.waitFor(() => expect(heartbeats(slowTab.events)).toBe(1));
  });

  test('extending never goes past the maximum lifetime, which closes it', async () => {
    const { clock, device } = setup({ lifetimeMs: 15 * MINUTE });
    const owner = device();
    const tab = await owner.tab();
    const c = await owner.start(tab.streamId);
    await clock.advance(9 * MINUTE);
    const extended = await owner.clipboards.extendClipboard({
      id: c.id,
      streamId: tab.streamId,
    });
    expect(timestampMs(extended.idleExpiresAt!)).toBe(15 * MINUTE);
    await clock.advance(6 * MINUTE);
    await vi.waitFor(() =>
      expect(tab.clipboardEvents().at(-1)?.closeReason).toBe(
        Clipboard_CloseReason.MAX_LIFETIME,
      ),
    );
  });

  test('only the previous stream takes a clipboard over', async () => {
    const { device } = setup();
    const owner = device();
    const first = await owner.tab();
    const c = await owner.start(first.streamId);
    first.abort.abort();

    // The same browser, but a stream ID it never had: nothing moves.
    const guess = await owner.tab('not-my-stream', [c.id]);
    expect(guess.clipboardEvents()).toEqual([]);
    const stillFirst = await rejection(
      owner.clipboards.extendClipboard({ id: c.id, streamId: guess.streamId }),
    );
    expect(stillFirst.code).toBe(Code.PermissionDenied);

    const back = await owner.tab(first.streamId, [c.id]);
    await vi.waitFor(() =>
      expect(back.clipboardEvents().map((x) => x.viewer)).toEqual([
        Clipboard_Viewer.OWNER,
      ]),
    );
    await owner.clipboards.extendClipboard({
      id: c.id,
      streamId: back.streamId,
    });
  });

  test('a listed clipboard comes back closed: with its reason, or as a stub', async () => {
    const { device } = setup();
    const owner = device();
    const first = await owner.tab();
    const c = await owner.start(first.streamId);
    await owner.clipboards.closeClipboard({
      id: c.id,
      streamId: first.streamId,
    });
    first.abort.abort();

    const back = await owner.tab(first.streamId, [c.id]);
    await vi.waitFor(() => expect(back.clipboardEvents()).toHaveLength(1));
    expect(back.clipboardEvents()[0]?.closeReason).toBe(
      Clipboard_CloseReason.BY_OWNER,
    );

    const later = await owner.tab(back.streamId, ['forgotten']);
    await vi.waitFor(() => expect(later.clipboardEvents()).toHaveLength(1));
    expect(later.clipboardEvents()[0]).toMatchObject({
      id: 'forgotten',
      state: Clipboard_State.CLOSED,
      closeReason: Clipboard_CloseReason.UNKNOWN,
    });
  });

  test('a reconnect may list at most the clipboard limit', async () => {
    const { device } = setup();
    const owner = device();
    const first = await owner.tab();
    const subscribe = owner.streams.subscribe({
      info: { name: 'Desk' },
      previousStreamId: first.streamId,
      clipboardIds: ['a', 'b'],
    });
    const err = await rejection(
      (async () => {
        for await (const _event of subscribe) {
          break;
        }
      })(),
    );
    expect(err.code).toBe(Code.InvalidArgument);
  });

  test('UpdatePresence renames the device for its neighbours', async () => {
    const { device } = setup();
    const mango = device();
    const kiwi = device();
    await mango.tab();
    const watcher = await kiwi.tab();
    await mango.devices.updatePresence({ info: { name: 'Papaya' } });
    await vi.waitFor(() => {
      const last = watcher.events.findLast((e) => e.event.case === 'presence');
      const nearby =
        last?.event.case === 'presence' ? last.event.value.nearby : [];
      expect(nearby.map((d) => d.info?.name)).toEqual(['Papaya']);
    });
  });

  test('UpdatePresence refuses a name outside 1 to 64 characters, counted trimmed, and keeps it trimmed', async () => {
    const { device } = setup();
    const mango = device();
    await mango.tab();
    const watcher = await device().tab();
    for (const name of ['', '   ', 'x'.repeat(65)]) {
      const err = await rejection(
        mango.devices.updatePresence({ info: { name } }),
      );
      expect(err.code).toBe(Code.InvalidArgument);
    }
    await expect(
      mango.devices.updatePresence({ info: { name: '🍑'.repeat(64) } }),
    ).resolves.toBeDefined();
    await mango.devices.updatePresence({ info: { name: '  Papaya  ' } });
    await vi.waitFor(() => {
      const last = watcher.events.findLast((e) => e.event.case === 'presence');
      const nearby =
        last?.event.case === 'presence' ? last.event.value.nearby : [];
      expect(nearby.map((d) => d.info?.name)).toEqual(['Papaya']);
    });
  });

  test('Subscribe refuses a name outside 1 to 64 characters, counted trimmed, and keeps it trimmed', async () => {
    const { device } = setup();
    const kiwi = device();
    for (const name of ['', '   ', 'x'.repeat(65)]) {
      const err = await rejection(
        (async () => {
          for await (const _event of kiwi.streams.subscribe({
            info: { name },
          })) {
            break;
          }
        })(),
      );
      expect(err.code).toBe(Code.InvalidArgument);
    }
    const watcher = await device().tab();
    await kiwi.tab(undefined, [], '  Kiwi  ');
    await vi.waitFor(() => {
      const last = watcher.events.findLast((e) => e.event.case === 'presence');
      const nearby =
        last?.event.case === 'presence' ? last.event.value.nearby : [];
      expect(nearby.map((d) => d.info?.name)).toEqual(['Kiwi']);
    });
  });
});
