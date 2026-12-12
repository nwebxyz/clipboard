import { timestampMs } from '@bufbuild/protobuf/wkt';
import {
  Code,
  ConnectError,
  createClient,
  createRouterTransport,
} from '@connectrpc/connect';
import {
  generateClipboardKeyPair,
  generateDeviceSecret,
  toBase64Url,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
  type Event,
  PublicClipboardService,
  PublicDeviceService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestClock } from '../../client/testing/clock.js';
import { DEVICE_SECRET_HEADER, IP_HEADER } from './callers.js';
import { createMockServer, type MockServerOptions } from './index.js';

const MINUTE = 60_000;

async function rejection(p: Promise<unknown>): Promise<ConnectError> {
  try {
    await p;
  } catch (err) {
    return ConnectError.from(err);
  }
  throw new Error('expected a rejection');
}

/** A server, and tabs that talk to it with raw clients. */
function setup(opts: Partial<MockServerOptions> = {}) {
  const clock = createTestClock();
  const server = createMockServer({ ...opts, clock });

  function device(secret: Uint8Array | null = generateDeviceSecret()) {
    const transport = createRouterTransport(server.register, {
      transport: {
        interceptors: [
          (next) => (req) => {
            if (secret)
              req.header.set(DEVICE_SECRET_HEADER, toBase64Url(secret));
            req.header.set(IP_HEADER, '192.0.2.1');
            return next(req);
          },
        ],
      },
    });
    const clipboards = createClient(PublicClipboardService, transport);
    const devices = createClient(PublicDeviceService, transport);
    const streams = createClient(PublicStreamService, transport);

    /** Opens a stream and keeps its events. */
    async function tab(previousStreamId?: string, clipboardIds: string[] = []) {
      const abort = new AbortController();
      const events: Event[] = [];
      const done = (async () => {
        for await (const e of streams.subscribe(
          { previousStreamId, clipboardIds },
          { signal: abort.signal },
        )) {
          events.push(e);
        }
      })().catch(() => undefined);
      await vi.waitFor(() => expect(events[0]?.event.case).toBe('connected'));
      const first = events[0]?.event;
      const streamId = first?.case === 'connected' ? first.value.streamId : '';
      const clipboardEvents = () =>
        events.flatMap((e) =>
          e.event.case === 'clipboard' ? [e.event.value] : [],
        );
      return { streamId, events, clipboardEvents, abort, done };
    }

    async function start(streamId: string): Promise<Clipboard> {
      const { publicKey } = await generateClipboardKeyPair();
      return clipboards.createClipboard({
        streamId,
        ownerPublicKey: publicKey,
        ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      });
    }

    return { clipboards, devices, streams, tab, start };
  }

  return { clock, server, device };
}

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
      previousStreamId: first.streamId,
      clipboardIds: ['a', 'b'],
    });
    const err = await rejection(
      (async () => {
        for await (const _event of subscribe) break;
      })(),
    );
    expect(err.code).toBe(Code.InvalidArgument);
  });

  test('joining RPCs answer unimplemented until their task', async () => {
    const { device } = setup();
    const err = await rejection(
      device().clipboards.lookupClipboard({ code: 'ABCDEF', streamId: 's' }),
    );
    expect(err.code).toBe(Code.Unimplemented);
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
});
