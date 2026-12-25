import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import {
  checkCode,
  generateClipboardKeyPair,
  randomBytes,
} from '@clipboard/crypto';
import {
  type AnswerJoinRequest,
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Member_Status,
  MemberState,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { PRESENCE_TTL } from '@clipboard/config';
import { describe, expect, test, vi } from 'vitest';
import {
  createTestWorld,
  reconnected,
  type TestWorld,
} from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import {
  CHECK_CODE,
  deviceIdOf,
  first,
  joinAndReveal,
  rowOf,
} from './testing/joining';
import type { Engine } from './types';

/*
 * Joining with a code (docs/joining.md): commit, answer, reveal, and what
 * each tab checks itself, against an honest server and a dishonest one.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Mango owns a clipboard; each name is an anonymous device on the same network. */
async function clipboardWith(...names: string[]) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const joiners: Engine[] = [];
  for (const name of names) {
    joiners.push(await open(world, name));
  }
  const id = await owner.startClipboard([]);
  const code = clipboardOf(owner, id).clipboard.code;
  return { world, owner, joiners, id, code };
}

describe('joining with a code', () => {
  test('both screens show the same check code, and approve lets the device in', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const shown = await joinAndReveal(kiwi, id, code);
    expect(clipboardOf(kiwi, id).role).toBe('member');
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toBe(shown),
    );

    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.JOINED),
    );
    expect(rowOf(owner, id, kiwi).warning).toBeUndefined();
    expect(clipboardOf(kiwi, id).role).toBe('member');
  });

  test('the owner tab answers each entry once, whatever snapshots follow', async () => {
    const world = createTestWorld();
    let release: (() => void) | undefined;
    // Holds the first answer on its way, so snapshots without it come meanwhile.
    const holdFirstAnswer: Interceptor = (next) => async (req) => {
      if (req.method.name === 'AnswerJoin' && release === undefined) {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return next(req);
    };
    const owner = await open(world, 'Mango', holdFirstAnswer);
    const kiwi = await open(world, 'Kiwi');
    const lychee = await open(world, 'Lychee');
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    await kiwi.joinByCode(formatCode(code));
    await vi.waitFor(() => expect(release).toBeDefined());
    await owner.extend(id);
    await owner.newCode(id);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.code).not.toBe(code),
    );
    expect(rowOf(owner, id, kiwi).member.ownerNonce).toHaveLength(0);
    release?.();
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );

    // New code doesn't disturb a waiting join, and the next device uses it.
    await joinAndReveal(lychee, id, clipboardOf(owner, id).clipboard.code);
    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('AnswerJoin')).toBe(2);
  });

  test('a link to the code joins too', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const link = `https://clipboard.now/#${formatCode(code)}`;
    expect(await kiwi.joinByCode(link)).toBe(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toBe(
        clipboardOf(kiwi, id).join?.checkCode,
      ),
    );
  });
});

describe('the check code of a code join', () => {
  test('is shown while it waits, and gone once joined', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toEqual({
        phase: 'joined',
        how: 'code',
      }),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.JOINED),
    );
    expect(rowOf(owner, id, kiwi).checkCode).toBeUndefined();
  });
});

describe('refusals on the card', () => {
  test('too many requests to join: the card shows it, and nothing is retried', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    // The API's answer past CLIPBOARD_MAX_PENDING.
    const refuse: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'RequestJoin') {
        return next(req);
      }
      throw new ConnectError('Too many.', Code.ResourceExhausted, undefined, [
        {
          desc: ClipboardErrorSchema,
          value: { reason: ClipboardError_Reason.TOO_MANY_REQUESTS },
        },
      ]);
    };
    const kiwi = await open(world, 'Kiwi', refuse);
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;

    expect(await kiwi.joinByCode(formatCode(code))).toBe(id);
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'ended',
      error: 'too-many-requests',
      how: 'code',
    });
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });
});

describe('a dishonest server', () => {
  test('a swapped owner key shows as two different codes', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const fake = await generateClipboardKeyPair();
    world.server.debug.patchOwnerKey(id, deviceIdOf(kiwi), fake.publicKey);

    const shown = await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    const row = rowOf(owner, id, kiwi);
    expect(row.checkCode).not.toBe(shown);
    // Each screen used the owner key it had: the real one, and the fake.
    const values = {
      clipboardId: id,
      memberPublicKey: row.member.publicKey,
      ownerNonce: row.member.ownerNonce,
    };
    const realKey = clipboardOf(owner, id).clipboard.ownerPublicKey;
    expect(row.checkCode).toBe(
      await checkCode({ ...values, ownerPublicKey: realKey }),
    );
    expect(shown).toBe(
      await checkCode({ ...values, ownerPublicKey: fake.publicKey }),
    );
  });

  test('the joiner keeps the owner key it looked up, whatever later snapshots say', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const fake = await generateClipboardKeyPair();
    let clipboardId = '';
    // Swaps the owner key in every snapshot after the lookup.
    const swapAfterLookup: Interceptor = (next) => (req) => {
      if (req.method.name === 'RequestJoin') {
        world.server.debug.patchOwnerKey(
          clipboardId,
          deviceIdOf(kiwi),
          fake.publicKey,
        );
      }
      return next(req);
    };
    const kiwi = await open(world, 'Kiwi', swapAfterLookup);
    clipboardId = await owner.startClipboard([]);
    const code = clipboardOf(owner, clipboardId).clipboard.code;

    const shown = await joinAndReveal(kiwi, clipboardId, code);
    expect(clipboardOf(kiwi, clipboardId).clipboard.ownerPublicKey).toEqual(
      fake.publicKey,
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, clipboardId, kiwi).checkCode).toBe(shown),
    );
  });

  test('values a later snapshot changes change neither screen', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const shown = await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toBe(shown),
    );

    const nonce = randomBytes(32);
    const fake = await generateClipboardKeyPair();
    world.server.debug.patchOwnerKey(id, deviceIdOf(kiwi), fake.publicKey);
    world.server.debug.patchMember(id, rowOf(owner, id, kiwi).member.id, {
      ownerNonce: nonce,
    });
    await vi.waitFor(() => {
      expect(rowOf(owner, id, kiwi).member.ownerNonce).toEqual(nonce);
      const own = first(clipboardOf(kiwi, id).members).member;
      expect(own.ownerNonce).toEqual(nonce);
    });
    expect(rowOf(owner, id, kiwi).checkCode).toBe(shown);
    expect(clipboardOf(kiwi, id).join?.checkCode).toBe(shown);
  });

  test('the owner tab uses its own key, whatever its snapshot shows', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const fake = await generateClipboardKeyPair();
    world.server.debug.patchOwnerKey(id, deviceIdOf(owner), fake.publicKey);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.ownerPublicKey).toEqual(
        fake.publicKey,
      ),
    );
    const shown = await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toBe(shown),
    );
  });

  test("an owner's answer swapped on its way shows as two different codes", async () => {
    const world = createTestWorld();
    const fake = randomBytes(32);
    let sent = new Uint8Array();
    // The server keeps the owner's nonce and hands the joiner one of its own.
    const swapAnswer: Interceptor = (next) => (req) => {
      if (!req.stream && req.method.name === 'AnswerJoin') {
        const message = req.message as AnswerJoinRequest;
        sent = new Uint8Array(message.ownerNonce);
        message.ownerNonce = fake;
      }
      return next(req);
    };
    const owner = await open(world, 'Mango', swapAnswer);
    const kiwi = await open(world, 'Kiwi');
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;

    const shown = await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    const row = rowOf(owner, id, kiwi);
    expect(row.member.ownerNonce).toEqual(fake);
    expect(row.checkCode).not.toBe(shown);
    // The owner used the value it sent; the joiner the one it received.
    const values = {
      clipboardId: id,
      ownerPublicKey: clipboardOf(owner, id).clipboard.ownerPublicKey,
      memberPublicKey: row.member.publicKey,
    };
    expect(row.checkCode).toBe(
      await checkCode({ ...values, ownerNonce: sent }),
    );
    expect(shown).toBe(await checkCode({ ...values, ownerNonce: fake }));
  });

  test('a key changed after the reveal is never approved', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const shown = await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toBe(shown),
    );
    const memberId = rowOf(owner, id, kiwi).member.id;

    const other = await generateClipboardKeyPair();
    world.server.debug.patchMember(id, memberId, {
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).warning).toBe('key-mismatch'),
    );
    expect(rowOf(owner, id, kiwi).checkCode).toBeUndefined();
    await expect(owner.approve(id, memberId)).rejects.toThrow(
      "The device's key doesn't match the one it committed to.",
    );
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
    // The owner tab rejects it by itself.
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.error).toBe('rejected'),
    );
    expect(rowOf(owner, id, kiwi).warning).toBe('key-mismatch');
  });
});

describe('the owner tab answers every request', () => {
  test('a 4th and a 5th request get their codes at once, with no click', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith(
      'Kiwi',
      'Lychee',
      'Papaya',
      'Plum',
      'Fig',
    );
    // None decided by the owner: every one waits, and every one is answered.
    for (const j of joiners) {
      const shown = await joinAndReveal(j, id, code);
      await vi.waitFor(() => expect(rowOf(owner, id, j).checkCode).toBe(shown));
    }
    expect(world.server.debug.calls('AnswerJoin')).toBe(5);
  });

  test('requests that ended without its user deciding hold back none after them', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith(
      'Kiwi',
      'Lychee',
      'Papaya',
      'Plum',
    );
    const [kiwi, lychee, papaya, plum] = joiners as [
      Engine,
      Engine,
      Engine,
      Engine,
    ];
    for (const j of [kiwi, lychee, papaya]) {
      await joinAndReveal(j, id, code);
      await j.cancelJoin(id);
    }
    await vi.waitFor(() =>
      expect(rowOf(owner, id, papaya).member.status).toBe(
        Member_Status.CANCELLED,
      ),
    );
    const shown = await joinAndReveal(plum, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, plum).checkCode).toBe(shown),
    );
    expect(world.server.debug.calls('AnswerJoin')).toBe(4);
  });
});

describe('errors and endings', () => {
  test('a code nobody uses shows not-found', async () => {
    const { joiners, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const unused = code === 'ABCDEF' ? 'ABC-DEG' : 'ABC-DEF';
    const cardId = await kiwi.joinByCode(unused);
    expect(clipboardOf(kiwi, cardId).join).toMatchObject({
      phase: 'ended',
      error: 'not-found',
    });
    expect(clipboardOf(kiwi, cardId).role).toBe('none');
  });

  test("a closed clipboard's code shows closed, and so does a code New code replaced", async () => {
    const { world, owner, joiners, id, code } = await clipboardWith(
      'Kiwi',
      'Lychee',
    );
    const [kiwi, lychee] = joiners as [Engine, Engine];
    await owner.newCode(id);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.code).not.toBe(code),
    );
    const replaced = await kiwi.joinByCode(formatCode(code));
    expect(clipboardOf(kiwi, replaced).join?.error).toBe('closed');

    const current = clipboardOf(owner, id).clipboard.code;
    await owner.close(id);
    await vi.waitFor(() => expect(owner.getState().clipboards).toEqual([]));
    const closed = await lychee.joinByCode(formatCode(current));
    expect(clipboardOf(lychee, closed).join).toMatchObject({
      phase: 'ended',
      error: 'closed',
    });
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
  });

  test('an anonymous tab that owns a clipboard gets clipboard-limit', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await kiwi.startClipboard([]);
    expect(await kiwi.joinByCode(formatCode(code))).toBe(id);
    expect(clipboardOf(kiwi, id).join).toMatchObject({
      phase: 'ended',
      error: 'clipboard-limit',
    });
    expect(clipboardOf(owner, id).members).toEqual([]);
  });

  test('a rejected device sees rejected and does not ask again', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await owner.reject(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toMatchObject({
        phase: 'ended',
        error: 'rejected',
      }),
    );
    expect(clipboardOf(kiwi, id).role).toBe('none');
    expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.REJECTED);
    await world.clock.advance(5 * MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });

  test('cancelJoin withdraws a waiting request and drops the card', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await kiwi.cancelJoin(id);
    expect(kiwi.getState().clipboards).toEqual([]);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(
        Member_Status.CANCELLED,
      ),
    );
  });

  test('a joiner whose stream drops keeps its entry and still joins', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    const shown = await joinAndReveal(kiwi, id, code);
    const [old] = world.server.debug.streams(deviceIdOf(kiwi));
    world.server.debug.dropStream(old?.id ?? '');
    await reconnected(world, kiwi, old?.id ?? '');
    expect(
      world.server.debug.streams(deviceIdOf(kiwi))[0]?.clipboardIds,
    ).toEqual([id]);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.state).toBe(MemberState.ACTIVE),
    );
    expect(rowOf(owner, id, kiwi).checkCode).toBe(shown);
    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
  });
});

describe('a clipboard that closes while a device waits for its owner', () => {
  const noticeOf = (engine: Engine, code: string) =>
    clipboardOf(engine, `code:${code}`);

  test('a card says so, with whose it was, through a reconnect, until it is dismissed', async () => {
    const { world, owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await owner.close(id);
    await vi.waitFor(() =>
      expect(noticeOf(kiwi, code)).toMatchObject({
        role: 'none',
        clipboard: { code, owner: { info: { name: 'Mango' } } },
        join: { phase: 'ended', error: 'not-let-in', how: 'code' },
        items: [],
        log: [],
      }),
    );
    expect(kiwi.getState().clipboards).toHaveLength(1);

    const [old] = world.server.debug.streams(deviceIdOf(kiwi));
    world.server.debug.dropStream(old?.id ?? '');
    await reconnected(world, kiwi, old?.id ?? '');
    expect(noticeOf(kiwi, code).join?.error).toBe('not-let-in');

    await kiwi.cancelJoin(`code:${code}`);
    expect(kiwi.getState().clipboards).toEqual([]);
  });

  test('typing its code again replaces the card', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await owner.close(id);
    await vi.waitFor(() =>
      expect(noticeOf(kiwi, code).join?.error).toBe('not-let-in'),
    );
    await kiwi.joinByCode(formatCode(code));
    expect(noticeOf(kiwi, code).join?.error).toBe('closed');
    expect(kiwi.getState().clipboards).toHaveLength(1);
  });

  test('a request the owner rejected gets no such card', async () => {
    const { owner, joiners, id, code } = await clipboardWith('Kiwi');
    const kiwi = first(joiners);
    await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    await owner.reject(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.error).toBe('rejected'),
    );
    await owner.close(id);
    await vi.waitFor(() => expect(kiwi.getState().clipboards).toEqual([]));
  });
});

describe('leaving and removing', () => {
  async function joined() {
    const setup = await clipboardWith('Kiwi');
    const kiwi = first(setup.joiners);
    await joinAndReveal(kiwi, setup.id, setup.code);
    await vi.waitFor(() =>
      expect(rowOf(setup.owner, setup.id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    await setup.owner.approve(
      setup.id,
      rowOf(setup.owner, setup.id, kiwi).member.id,
    );
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, setup.id).join?.phase).toBe('joined'),
    );
    return { ...setup, kiwi };
  }

  test('a member already let in: the clipboard just goes when it closes', async () => {
    const { owner, kiwi, id } = await joined();
    await owner.close(id);
    await vi.waitFor(() => expect(kiwi.getState().clipboards).toEqual([]));
  });

  test('a removed member drops to none, with its entry REMOVED, which goes after PRESENCE_TTL', async () => {
    const { world, owner, kiwi, id } = await joined();
    await owner.removeMember(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() => expect(clipboardOf(kiwi, id).role).toBe('none'));
    expect(first(clipboardOf(kiwi, id).members).member.status).toBe(
      Member_Status.REMOVED,
    );
    expect(clipboardOf(kiwi, id).log).toEqual([]);
    expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.REMOVED);

    await world.clock.advance(PRESENCE_TTL - 1);
    expect(clipboardOf(owner, id).members).toHaveLength(1);
    await world.clock.advance(1);
    await vi.waitFor(() => expect(clipboardOf(owner, id).members).toEqual([]));
  });

  test('a member that leaves shows as left, then goes after PRESENCE_TTL', async () => {
    const { world, owner, kiwi, id } = await joined();
    await kiwi.leave(id);
    expect(kiwi.getState().clipboards).toEqual([]);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.LEFT),
    );
    await world.clock.advance(PRESENCE_TTL);
    await vi.waitFor(() => expect(clipboardOf(owner, id).members).toEqual([]));
  });

  test('when the owner is gone, the last member leaving closes the clipboard', async () => {
    const { world, owner, kiwi, id } = await joined();
    const seen: Clipboard[] = [];
    world.server.on('clipboard', (c) => seen.push(c));
    await owner.leave(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).clipboard.ownerState).toBe(MemberState.GONE),
    );
    expect(seen.at(-1)?.state).toBe(Clipboard_State.OPEN);
    await kiwi.leave(id);
    await vi.waitFor(() =>
      expect(seen.at(-1)?.state).toBe(Clipboard_State.CLOSED),
    );
    expect(seen.at(-1)?.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
  });
});
