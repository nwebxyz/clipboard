import { clone } from '@bufbuild/protobuf';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { bytesEqual, generateClipboardKeyPair } from '@clipboard/crypto';
import {
  type Clipboard,
  ClipboardSchema,
  type Event,
  EventSchema,
  Member_Status,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import {
  CHECK_CODE,
  deviceIdOf,
  first,
  joinAndReveal,
  rowOf,
} from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * What each tab checks itself (docs/joining.md), past the happy path: a
 * joiner doesn't believe JOINED before it revealed, the owner approves only a
 * waiting key it never turned down and only once AcceptJoin went through, a
 * failed self-rejection goes again, a closed clipboard isn't asked again, a
 * member sees nothing of other members, and a join survives the owner
 * reconnecting.
 */

const SECOND = 1000;

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Fails the first call to `method` before it reaches the server. */
function failFirst(method: string): Interceptor {
  let failed = false;
  return (next) => async (req) => {
    if (req.method.name === method && !failed) {
      failed = true;
      throw new ConnectError('The call dropped.', Code.Unavailable);
    }
    return next(req);
  };
}

/** Holds every call to `method` until `release`. */
function hold(method: string) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  const intercept: Interceptor = (next) => async (req) => {
    if (req.method.name === method) await released;
    return next(req);
  };
  return { intercept, release: () => release() };
}

/** Mango owns a clipboard, with its own interceptor; Kiwi joins it. */
async function scene(
  ownerIntercept?: Interceptor,
  kiwiIntercept?: Interceptor,
) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango', ownerIntercept);
  const kiwi = await open(world, 'Kiwi', kiwiIntercept);
  const id = await owner.startClipboard([]);
  const code = clipboardOf(owner, id).clipboard.code;
  return { world, owner, kiwi, id, code };
}

/** Kiwi reveals, and the owner shows the same check code. */
async function revealed(s: Awaited<ReturnType<typeof scene>>) {
  const shown = await joinAndReveal(s.kiwi, s.id, s.code);
  await vi.waitFor(() =>
    expect(rowOf(s.owner, s.id, s.kiwi).checkCode).toBe(shown),
  );
  return rowOf(s.owner, s.id, s.kiwi).member.id;
}

describe('the joiner', () => {
  test('does not believe a JOINED that comes before its reveal', async () => {
    const answer = hold('AnswerJoin');
    const { world, kiwi, id, code } = await scene(answer.intercept);
    await kiwi.joinByCode(formatCode(code));
    await vi.waitFor(() => {
      expect(clipboardOf(kiwi, id).join?.phase).toBe('waiting-answer');
      expect(clipboardOf(kiwi, id).members).toHaveLength(1);
    });
    const memberId = first(clipboardOf(kiwi, id).members).member.id;
    world.server.debug.patchMember(id, memberId, {
      status: Member_Status.JOINED,
    });
    await vi.waitFor(() =>
      expect(first(clipboardOf(kiwi, id).members).member.status).toBe(
        Member_Status.JOINED,
      ),
    );
    await world.clock.advance(SECOND);
    expect(clipboardOf(kiwi, id).join?.phase).toBe('waiting-answer');
    expect(world.server.debug.calls('RevealJoin')).toBe(0);
    answer.release();
  });

  test('never asks again to join a clipboard that closed on it, whatever a lookup says', async () => {
    let firstLookup: unknown;
    // Answers every later lookup with the first answer: open, as it was.
    const replay: Interceptor = (next) => async (req) => {
      if (req.method.name === 'LookupClipboard' && firstLookup) {
        return firstLookup as Awaited<ReturnType<typeof next>>;
      }
      const res = await next(req);
      if (req.method.name === 'LookupClipboard') firstLookup = res;
      return res;
    };
    const s = await scene(undefined, replay);
    const memberId = await revealed(s);
    await s.owner.reject(s.id, memberId);
    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.error).toBe('rejected'),
    );
    await s.owner.close(s.id);
    await vi.waitFor(() =>
      expect(s.kiwi.getState().clipboards.map((c) => c.clipboard.id)).toEqual(
        [],
      ),
    );

    // It knows the clipboard closed: the code shows a closed card.
    const card = await s.kiwi.joinByCode(formatCode(s.code));
    expect(card).not.toBe(s.id);
    expect(clipboardOf(s.kiwi, card).join).toMatchObject({
      phase: 'ended',
      error: 'closed',
    });
    expect(s.world.server.debug.calls('RequestJoin')).toBe(1);
  });
});

describe('the owner tab approves', () => {
  test('only a waiting entry: a joined one is not approved again', async () => {
    const s = await scene();
    const memberId = await revealed(s);
    await s.owner.approve(s.id, memberId);
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
        Member_Status.JOINED,
      ),
    );
    await expect(s.owner.approve(s.id, memberId)).rejects.toThrow(
      "This device isn't waiting for approval.",
    );
    expect(s.world.server.debug.calls('AcceptJoin')).toBe(1);
    expect(rowOf(s.owner, s.id, s.kiwi).warning).toBeUndefined();
  });

  test('a key only once AcceptJoin went through', async () => {
    const s = await scene(failFirst('AcceptJoin'));
    const memberId = await revealed(s);
    await expect(s.owner.approve(s.id, memberId)).rejects.toThrow(
      'The call dropped.',
    );
    // The server says joined anyway: the tab never approved that key.
    s.world.server.debug.patchMember(s.id, memberId, {
      status: Member_Status.JOINED,
    });
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
        Member_Status.JOINED,
      ),
    );
    expect(rowOf(s.owner, s.id, s.kiwi).warning).toBe('not-approved');
  });

  test('never an entry its user rejected, even when the server shows it waiting again', async () => {
    const s = await scene();
    const memberId = await revealed(s);
    await s.owner.reject(s.id, memberId);
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
        Member_Status.REJECTED,
      ),
    );
    s.world.server.debug.patchMember(s.id, memberId, {
      status: Member_Status.PENDING,
    });
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
        Member_Status.PENDING,
      ),
    );
    await expect(s.owner.approve(s.id, memberId)).rejects.toThrow(
      'This request was rejected.',
    );
    expect(s.world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test('never an entry the tab rejected for its key, even with the right key back', async () => {
    const s = await scene();
    const memberId = await revealed(s);
    const realKey = rowOf(s.owner, s.id, s.kiwi).member.publicKey;
    const other = await generateClipboardKeyPair();
    s.world.server.debug.patchMember(s.id, memberId, {
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.error).toBe('rejected'),
    );
    s.world.server.debug.patchMember(s.id, memberId, {
      publicKey: realKey,
      status: Member_Status.PENDING,
    });
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
        Member_Status.PENDING,
      ),
    );
    await expect(s.owner.approve(s.id, memberId)).rejects.toThrow(
      'This request was rejected.',
    );
    expect(s.world.server.debug.calls('AcceptJoin')).toBe(0);
  });
});

describe("the owner tab's own rejection", () => {
  test('goes again on a later snapshot when it failed', async () => {
    const s = await scene(failFirst('DeclineJoin'));
    const memberId = await revealed(s);
    const other = await generateClipboardKeyPair();
    s.world.server.debug.patchMember(s.id, memberId, {
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).warning).toBe('key-mismatch'),
    );
    await s.world.clock.advance(SECOND);
    expect(rowOf(s.owner, s.id, s.kiwi).member.status).toBe(
      Member_Status.PENDING,
    );

    await s.owner.extend(s.id);
    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.error).toBe('rejected'),
    );
    expect(s.world.server.debug.calls('DeclineJoin')).toBe(1);
  });
});

/** Records every clipboard snapshot the tab's stream brings. */
function recordSnapshots(seen: Clipboard[]): Interceptor {
  return (next) => async (req) => {
    const res = await next(req);
    if (!res.stream || req.method.name !== 'Subscribe') return res;
    const source = res.message as AsyncIterable<Event>;
    async function* recorded() {
      for await (const e of source) {
        if (e.event.case === 'clipboard') {
          seen.push(clone(ClipboardSchema, e.event.value));
        }
        yield clone(EventSchema, e);
      }
    }
    return { ...res, message: recorded() };
  };
}

describe('who sees what', () => {
  test('a member never sees another member: not its entry, key or IP', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const kiwiSaw: Clipboard[] = [];
    const lycheeSaw: Clipboard[] = [];
    const kiwi = await open(world, 'Kiwi', recordSnapshots(kiwiSaw));
    const lychee = await open(world, 'Lychee', recordSnapshots(lycheeSaw));
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    await joinAndReveal(lychee, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, lychee).checkCode).toMatch(CHECK_CODE),
    );

    // The owner sees both, with their IPs.
    const ownerView = clipboardOf(owner, id).clipboard;
    expect(ownerView.members).toHaveLength(2);
    expect(ownerView.members.every((m) => m.publicIp !== undefined)).toBe(true);

    const pairs: [Engine, Clipboard[], Engine][] = [
      [kiwi, kiwiSaw, lychee],
      [lychee, lycheeSaw, kiwi],
    ];
    for (const [self, saw, other] of pairs) {
      const otherKey = rowOf(owner, id, other).member.publicKey;
      const views = saw.filter((c) => c.id === id);
      expect(views.length).toBeGreaterThan(0);
      for (const c of views) {
        for (const m of c.members) {
          expect(m.deviceId).toBe(deviceIdOf(self));
          expect(m.publicIp).toBeUndefined();
          expect(bytesEqual(m.publicKey, otherKey)).toBe(false);
        }
      }
    }
  });
});

describe('the owner reconnecting during a join', () => {
  test('a request made just before the drop is answered once the owner is back', async () => {
    const s = await scene();
    s.world.server.debug.holdEvents(true);
    await s.kiwi.joinByCode(formatCode(s.code));
    const [ownerStream] = s.world.server.debug.streams(deviceIdOf(s.owner));
    s.world.server.debug.dropStream(ownerStream?.id ?? '');
    s.world.server.debug.holdEvents(false);
    await vi.waitFor(() =>
      expect(s.owner.getState().connection).toBe('reconnecting'),
    );
    await s.world.clock.advance(SECOND);
    await vi.waitFor(() => expect(s.owner.getState().connection).toBe('open'));

    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.phase).toBe('revealed'),
    );
    const shown = clipboardOf(s.kiwi, s.id).join?.checkCode;
    await vi.waitFor(() =>
      expect(rowOf(s.owner, s.id, s.kiwi).checkCode).toBe(shown),
    );
    await s.owner.approve(s.id, rowOf(s.owner, s.id, s.kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.phase).toBe('joined'),
    );
    expect(s.world.server.debug.calls('AnswerJoin')).toBe(1);
  });

  test('a revealed request keeps its check code, and the owner approves it after the drop', async () => {
    const s = await scene();
    const memberId = await revealed(s);
    const shown = rowOf(s.owner, s.id, s.kiwi).checkCode;
    const [ownerStream] = s.world.server.debug.streams(deviceIdOf(s.owner));
    s.world.server.debug.dropStream(ownerStream?.id ?? '');
    await vi.waitFor(() =>
      expect(s.owner.getState().connection).toBe('reconnecting'),
    );
    await s.world.clock.advance(SECOND);
    await vi.waitFor(() => expect(s.owner.getState().connection).toBe('open'));
    expect(clipboardOf(s.owner, s.id).role).toBe('owner');
    expect(rowOf(s.owner, s.id, s.kiwi).checkCode).toBe(shown);

    await s.owner.approve(s.id, memberId);
    await vi.waitFor(() =>
      expect(clipboardOf(s.kiwi, s.id).join?.phase).toBe('joined'),
    );
    expect(rowOf(s.owner, s.id, s.kiwi).warning).toBeUndefined();
    expect(s.world.server.debug.calls('AnswerJoin')).toBe(1);
  });
});
