import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  StreamError_Reason,
  StreamErrorSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld } from '../mock/testing/world.js';
import { isRateLimited } from './rateLimit.js';
import { clipboardOf } from './testing/engine.js';
import { lastMine, until } from './testing/items.js';
import type { Engine } from './types.js';

/*
 * A bare resource_exhausted, with no detail, always means "rate limited"
 * (packages/proto/CLAUDE.md, rule 11): what the person asked for ends, the
 * card says it's busy, and the person tries again. Nothing goes again by
 * itself.
 */

const SECOND = 1000;

const rateLimited = () =>
  new ConnectError('Too many calls.', Code.ResourceExhausted);

/** Answers `method` rate limited while `armed.on`; counts its tries. */
function limiting(method: string) {
  const armed = { on: false, tries: 0 };
  const intercept: Interceptor = (next) => (req) => {
    if (!armed.on || req.method.name !== method) return next(req);
    armed.tries++;
    return Promise.reject(rateLimited());
  };
  return { armed, intercept };
}

describe('isRateLimited', () => {
  test('a bare resource_exhausted, and nothing else', () => {
    expect(isRateLimited(rateLimited())).toBe(true);
    const withDetail = (
      detail: ConstructorParameters<typeof ConnectError>[3],
    ) =>
      new ConnectError('Refused.', Code.ResourceExhausted, undefined, detail);
    expect(
      isRateLimited(
        withDetail([
          {
            desc: StreamErrorSchema,
            value: { reason: StreamError_Reason.STREAM_LIMIT },
          },
        ]),
      ),
    ).toBe(false);
    expect(
      isRateLimited(
        withDetail([
          {
            desc: ClipboardErrorSchema,
            value: { reason: ClipboardError_Reason.FULL },
          },
        ]),
      ),
    ).toBe(false);
    expect(isRateLimited(new ConnectError('Down.', Code.Unavailable))).toBe(
      false,
    );
    expect(isRateLimited(new Error('Something else.'))).toBe(false);
  });
});

describe('a bare resource_exhausted on what the person asked for', () => {
  type Act = (e: Engine, o: { own: string; code: string }) => Promise<unknown>;
  test.each<[string, string, Act]>([
    ['starting a clipboard', 'CreateClipboard', (e) => e.startClipboard([])],
    [
      'joining with a code',
      'LookupClipboard',
      (e, { code }) => e.joinByCode(code),
    ],
    ['Extend', 'ExtendClipboard', (e, { own }) => e.extend(own)],
    ['New code', 'CreateClipboardCode', (e, { own }) => e.newCode(own)],
  ])(
    '%s ends it, rate limited, and nothing goes again by itself',
    async (_, method, act) => {
      const world = createTestWorld();
      const { armed, intercept } = limiting(method);
      const kiwi = await world.device({ name: 'Kiwi' });
      const mango = await world.device({ name: 'Mango', intercept });
      await vi.waitFor(() => {
        expect(kiwi.getState().connection).toBe('open');
        expect(mango.getState().connection).toBe('open');
      });
      const theirs = await kiwi.startClipboard([]);
      const code = clipboardOf(kiwi, theirs).clipboard.code;
      const own = await mango.startClipboard([]);
      const cards = mango.getState().clipboards.length;

      armed.on = true;
      const err = await act(mango, { own, code }).catch((e: unknown) => e);
      expect(isRateLimited(err)).toBe(true);
      await world.clock.advance(60 * SECOND);
      expect(armed.tries).toBe(1);
      // No card started or joined; its own card stays as it was.
      expect(mango.getState().clipboards).toHaveLength(cards);
      expect(clipboardOf(mango, own).role).toBe('owner');
    },
  );

  test('adding an item: its upload fails as busy, and CreateItem goes once', async () => {
    const world = createTestWorld();
    const { armed, intercept } = limiting('CreateItem');
    const mango = await world.device({ name: 'Mango', intercept });
    await vi.waitFor(() => expect(mango.getState().connection).toBe('open'));
    const id = await mango.startClipboard([]);

    armed.on = true;
    await mango
      .addItems(id, [{ kind: 'text', text: 'Hello' }])
      .catch(() => undefined);
    await until(world.clock, () =>
      expect(lastMine(mango, id).upload?.failed).toBe('busy'),
    );
    await world.clock.advance(60 * SECOND);
    expect(armed.tries).toBe(1);
  });
});
