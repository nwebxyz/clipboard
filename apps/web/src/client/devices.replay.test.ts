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
} from '../mock/testing/devices';
import { createTestWorld } from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { deviceIdOf } from './testing/joining';

/*
 * An owner key shown again under another clipboard ID. The owner's signature
 * covers its clipboard key, not the ID, so a dishonest server can do that.
 * The joining side trusts the API (docs/joining.md, "The signatures"): it
 * joins such a copy like any other clipboard of the account.
 */

/**
 * A dishonest server on the device's stream: copies of the first clipboard it
 * shows the device as viewer NONE, under other IDs. `burst` copies right after
 * that first one; `push` sends more after the next event.
 */
function replayer(burst = 0) {
  let seen: Clipboard | undefined;
  const queued: Clipboard[] = [];
  const copy = (id: string) => {
    const c = clone(ClipboardSchema, seen!);
    c.id = id;
    return c;
  };
  async function* replay(events: AsyncIterable<Event>) {
    for await (const e of events) {
      const c = e.event.case === 'clipboard' ? e.event.value : undefined;
      const first = seen === undefined && c?.viewer === Clipboard_Viewer.NONE;
      if (first) {
        seen = clone(ClipboardSchema, c);
      }
      yield e;
      if (first) {
        for (let n = 1; n <= burst; n++) {
          queued.push(copy(`burst-${n}`));
        }
      }
      for (const value of queued.splice(0)) {
        yield create(EventSchema, { event: { case: 'clipboard', value } });
      }
    }
  }
  const intercept: Interceptor = (next) => async (req) => {
    const res = await next(req);
    if (!res.stream) {
      return res;
    }
    return { ...res, message: replay(res.message as AsyncIterable<Event>) };
  };
  return { intercept, push: (id: string) => queued.push(copy(id)) };
}

async function joinedOwnDevice(burst = 0) {
  const world = createTestWorld();
  const mango = await prepareDevice('Mango');
  const macbook = await prepareDevice('Work MacBook');
  await trustEachOther(mango, macbook);
  const owner = await startDevice(world, mango);
  const replays = replayer(burst);
  const device = await startDevice(world, macbook, {
    intercept: replays.intercept,
  });
  const id = await owner.startClipboard([]);
  await vi.waitFor(() =>
    expect(clipboardOf(device, id).join?.phase).toBe('joined'),
  );
  // An event every device of the account gets, to carry what's queued.
  let n = 0;
  const nudge = () => owner.renameDevice(deviceIdOf(owner), `Mango ${++n}`);
  return { world, owner, device, id, replays, nudge };
}

describe('a replayed owner key', () => {
  test('shown under another clipboard ID while joined, it joins like any other', async () => {
    const { world, device, replays, nudge } = await joinedOwnDevice();
    replays.push('replayed');
    await nudge();
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RequestJoin')).toBe(2),
    );
    // The API has no such clipboard: the card shows the refusal.
    await vi.waitFor(() =>
      expect(clipboardOf(device, 'replayed').join?.phase).toBe('ended'),
    );
  });

  test('in the same burst as the original, each joins like any other', async () => {
    const { world } = await joinedOwnDevice(3);
    await vi.waitFor(() =>
      expect(world.server.debug.calls('RequestJoin')).toBe(4),
    );
  });
});
