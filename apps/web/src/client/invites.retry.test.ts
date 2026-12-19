import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { deviceIdOf } from './testing/joining';
import type { Engine } from './types';

/*
 * Accept on an invite whose start didn't get through starts it again, on
 * that click only (docs/joining.md, "Errors the client acts on": it doesn't
 * start again by itself). A retry that fails or stops before it sends
 * anything leaves nothing behind that starts by itself later.
 */

const MINUTE = 60 * 1000;

/** Runs before the next key pair is made, once: it may wait or throw. */
const keys = vi.hoisted(() => ({
  before: undefined as (() => Promise<void>) | undefined,
}));

vi.mock('@clipboard/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clipboard/crypto')>();
  return {
    ...actual,
    async generateClipboardKeyPair() {
      const before = keys.before;
      keys.before = undefined;
      if (before) {
        await before();
      }
      return actual.generateClipboardKeyPair();
    },
  };
});

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Kiwi's first RequestJoin drops: its invite card says the start failed. */
async function failedStart() {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const sent = { requests: 0 };
  const dropFirst: Interceptor = (next) => async (req) => {
    if (req.method.name === 'RequestJoin' && ++sent.requests === 1) {
      throw new ConnectError('The call dropped.', Code.Unavailable);
    }
    return next(req);
  };
  const kiwi = await open(world, 'Kiwi', dropFirst);
  const id = await owner.startClipboard([]);
  await owner.invite(deviceIdOf(kiwi), id);
  await vi.waitFor(() =>
    expect(clipboardOf(kiwi, id).join?.error).toBe('failed'),
  );
  return { world, owner, kiwi, id, sent };
}

/** What could start an invite by itself: the page shown again, time. */
async function nudge(world: TestWorld, kiwi: Engine) {
  kiwi.setVisible(false);
  kiwi.setVisible(true);
  await world.clock.advance(MINUTE);
}

describe('a retry that sends nothing', () => {
  test("its key pair can't be made: Accept fails, and nothing starts again by itself", async () => {
    const { world, kiwi, id, sent } = await failedStart();
    keys.before = () => Promise.reject(new Error('No key pair.'));

    await expect(kiwi.acceptInvite(id)).rejects.toThrow('No key pair.');
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'ended',
      error: 'failed',
      how: 'invite',
    });
    await nudge(world, kiwi);
    expect(sent.requests).toBe(1);
    expect(clipboardOf(kiwi, id).join?.error).toBe('failed');

    // Its user may try again.
    await kiwi.acceptInvite(id);
    expect(sent.requests).toBe(2);
  });

  test('the page hidden while its key pair is made: it stops, and nothing starts again by itself', async () => {
    const { world, kiwi, id, sent } = await failedStart();
    let release: (() => void) | undefined;
    keys.before = () => new Promise<void>((resolve) => (release = resolve));

    const retry = kiwi.acceptInvite(id);
    await vi.waitFor(() => expect(release).toBeDefined());
    kiwi.setVisible(false);
    release?.();
    await retry;
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'ended',
      error: 'failed',
      how: 'invite',
    });
    await nudge(world, kiwi);
    expect(sent.requests).toBe(1);

    // Its user may try again.
    await kiwi.acceptInvite(id);
    expect(sent.requests).toBe(2);
  });
});
