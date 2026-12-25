import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { generateClipboardKeyPair } from '@clipboard/crypto';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Item_State,
  Member_Status,
  Member_Via,
  type RequestJoinRequest,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world';
import { createMemoryDeviceStore } from './identity';
import { clipboardOf, rejection } from './testing/engine';
import { until } from './testing/items';
import { CHECK_CODE, deviceIdOf, rowOf } from './testing/joining';
import type { Engine } from './types';

/*
 * Inviting a device on this network (docs/joining.md): the owner invites, the
 * invited tab commits, reveals and accepts, and the owner tab lets it in.
 * Every invite starts by itself, however many are waiting, but only while
 * the tab is visible.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;

async function open(
  world: TestWorld,
  name: string,
  opts: { ip?: string; intercept?: Interceptor } = {},
): Promise<Engine> {
  const engine = await world.device({ name, ...opts });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

function reason(err: ConnectError) {
  return err.findDetails(ClipboardErrorSchema)[0]?.reason;
}

/** Mango owns a clipboard; Kiwi is on the same network. */
async function scene() {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const kiwi = await open(world, 'Kiwi');
  const id = await owner.startClipboard([]);
  return { world, owner, kiwi, id };
}

/** Waits until `joiner` shows its check code for `id`, and the owner the same. */
async function revealedOn(owner: Engine, joiner: Engine, id: string) {
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('revealed'),
  );
  const shown = clipboardOf(joiner, id).join?.checkCode;
  expect(shown).toMatch(CHECK_CODE);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toBe(shown),
  );
  return shown;
}

describe('an invite whose clipboard closes', () => {
  test('accepted, and nothing of the owner’s opened yet: a card says it closed', async () => {
    const { owner, kiwi, id } = await scene();
    const { code } = clipboardOf(owner, id).clipboard;
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    await owner.close(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, `code:${code}`).join).toEqual({
        phase: 'ended',
        error: 'not-let-in',
        how: 'invite',
      }),
    );
  });

  test('not answered: its card just goes', async () => {
    const { owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await owner.close(id);
    await vi.waitFor(() => expect(kiwi.getState().clipboards).toEqual([]));
  });
});

describe('inviting a device on this network', () => {
  test('the codes match, the invited tab accepts, and Let in approves its key', async () => {
    const { world, owner, kiwi, id } = await scene();
    kiwi.setVisible(false);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member).toMatchObject({
        status: Member_Status.INVITED,
        via: Member_Via.INVITE,
      }),
    );
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('committing'),
    );
    expect(clipboardOf(kiwi, id).role).toBe('member');
    // Not started while hidden: the card still says it's an invite.
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'committing',
      how: 'invite',
    });

    kiwi.setVisible(true);
    const shown = await revealedOn(owner, kiwi, id);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi)).toMatchObject({
        member: { status: Member_Status.JOINED },
        awaitingLetIn: true,
        checkCode: shown,
      }),
    );
    expect(rowOf(owner, id, kiwi).warning).toBeUndefined();
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );

    // Let in is the owner tab's own decision: no call goes out.
    const calls = ['AcceptJoin', 'DeclineJoin', 'RemoveMember'].map((m) =>
      world.server.debug.calls(m),
    );
    await owner.letIn(id, rowOf(owner, id, kiwi).member.id);
    const row = rowOf(owner, id, kiwi);
    expect(row.awaitingLetIn).toBe(false);
    expect(row.warning).toBeUndefined();
    expect(row.checkCode).toBeUndefined();
    expect(
      ['AcceptJoin', 'DeclineJoin', 'RemoveMember'].map((m) =>
        world.server.debug.calls(m),
      ),
    ).toEqual(calls);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
  });

  test('a device on another network is refused with NOT_ON_NETWORK', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const away = await open(world, 'Plum', { ip: '198.51.100.7' });
    const id = await owner.startClipboard([]);
    const err = await rejection(owner.invite(deviceIdOf(away), id));
    expect(err.code).toBe(Code.FailedPrecondition);
    expect(reason(err)).toBe(ClipboardError_Reason.NOT_ON_NETWORK);
    expect(clipboardOf(owner, id).members).toEqual([]);
    expect(away.getState().clipboards).toEqual([]);
  });

  test('a device that has gone is taken off "On this network"', async () => {
    const { world, owner, kiwi, id } = await scene();
    await vi.waitFor(() => expect(owner.getState().nearby).toHaveLength(1));
    world.server.debug.holdEvents(true);
    kiwi.stop();
    await vi.waitFor(() =>
      expect(world.server.debug.streams(deviceIdOf(kiwi))).toEqual([]),
    );
    const err = await rejection(owner.invite(deviceIdOf(kiwi), id));
    expect(reason(err)).toBe(ClipboardError_Reason.NOT_ON_NETWORK);
    expect(owner.getState().nearby).toEqual([]);
    world.server.debug.holdEvents(false);
  });

  test('invite into a new clipboard starts one and invites into it', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const kiwi = await open(world, 'Kiwi');
    kiwi.setVisible(false);
    await owner.invite(deviceIdOf(kiwi), 'new');
    const [c] = owner.getState().clipboards;
    expect(c?.role).toBe('owner');
    const id = c?.clipboard.id ?? '';
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.INVITED),
    );
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('committing'),
    );
  });

  test('the invited tab declines: DECLINED, and its card goes', async () => {
    const { owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await kiwi.declineInvite(id);
    expect(kiwi.getState().clipboards).toEqual([]);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.DECLINED),
    );
  });

  test('the owner withdraws the invite: CANCELLED', async () => {
    const { owner, kiwi, id } = await scene();
    kiwi.setVisible(false);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.INVITED),
    );
    await owner.cancelInvite(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(
        Member_Status.CANCELLED,
      ),
    );
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toMatchObject({
        phase: 'ended',
        error: 'cancelled',
        how: 'invite',
      }),
    );
    expect(clipboardOf(kiwi, id).role).toBe('none');
  });

  test('a device invited again after declining gets the new invite', async () => {
    const { owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await kiwi.declineInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.DECLINED),
    );
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
  });
});

describe('the invited tab', () => {
  test('commits to a new invite only while it is visible', async () => {
    const { world, owner, kiwi, id } = await scene();
    kiwi.setVisible(false);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('committing'),
    );
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    kiwi.setVisible(true);
    await revealedOn(owner, kiwi, id);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });

  test('holds the invite; the other tabs of its device see it open in another tab', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const store = createMemoryDeviceStore();
    const front = await world.device({ name: 'Kiwi', store });
    const back = await world.device({ name: 'Kiwi', store });
    await vi.waitFor(() => expect(back.getState().connection).toBe('open'));
    back.setVisible(false);
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(front), id);
    await revealedOn(owner, front, id);
    await vi.waitFor(() =>
      expect(clipboardOf(back, id).role).toBe('other-tab'),
    );
    expect(clipboardOf(back, id).join).toBeUndefined();
    back.setVisible(true);
    await world.clock.advance(SECOND);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });

  test('does not believe a JOINED before its user accepted', async () => {
    const { world, owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    const memberId = rowOf(owner, id, kiwi).member.id;
    world.server.debug.patchMember(id, memberId, {
      status: Member_Status.JOINED,
    });
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).members[0]?.member.status).toBe(
        Member_Status.JOINED,
      ),
    );
    expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed');
  });

  test('uses the owner key it got with the invite: a swapped one shows two codes', async () => {
    const { world, owner, kiwi, id } = await scene();
    const fake = await generateClipboardKeyPair();
    world.server.debug.patchOwnerKey(id, deviceIdOf(kiwi), fake.publicKey);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('revealed'),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    expect(rowOf(owner, id, kiwi).checkCode).not.toBe(
      clipboardOf(kiwi, id).join?.checkCode,
    );
  });

  test('a commit that failed on its way shows why and does not start again by itself; Decline still works', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let failed = false;
    const failFirstRequest: Interceptor = (next) => async (req) => {
      if (req.method.name === 'RequestJoin' && !failed) {
        failed = true;
        throw new ConnectError('The call dropped.', Code.Unavailable);
      }
      return next(req);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: failFirstRequest });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toEqual({
        phase: 'ended',
        error: 'failed',
        how: 'invite',
      }),
    );
    // Later snapshots of the open invite don't start it again.
    await owner.extend(id);
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.INVITED);

    await kiwi.declineInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.DECLINED),
    );
  });
});

describe('Accept after a start that failed', () => {
  test('the invite still open: Accept starts it again, with a fresh commitment, only on the click; then it joins', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const commitments: Uint8Array[] = [];
    const failFirstRequest: Interceptor = (next) => async (req) => {
      if (req.method.name === 'RequestJoin') {
        const message = req.message as RequestJoinRequest;
        commitments.push(new Uint8Array(message.keyCommitment));
        if (commitments.length === 1) {
          throw new ConnectError('The call dropped.', Code.Unavailable);
        }
      }
      return next(req);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: failFirstRequest });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.error).toBe('failed'),
    );
    // Nothing starts it again by itself.
    await owner.extend(id);
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    expect(commitments).toHaveLength(1);
    expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.INVITED);

    await kiwi.acceptInvite(id);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
    expect(commitments).toHaveLength(2);
    expect(commitments[1]).not.toEqual(commitments[0]);
    expect(rowOf(owner, id, kiwi).member.keyCommitment).toEqual(commitments[1]);
    // As after a first start: the code shows, and Accept accepts.
    await revealedOn(owner, kiwi, id);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
  });

  test('two clicks start it again once', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let failed = false;
    const failFirstRequest: Interceptor = (next) => async (req) => {
      if (req.method.name === 'RequestJoin' && !failed) {
        failed = true;
        throw new ConnectError('The call dropped.', Code.Unavailable);
      }
      return next(req);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: failFirstRequest });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.error).toBe('failed'),
    );
    await Promise.all([kiwi.acceptInvite(id), kiwi.acceptInvite(id)]);
    await revealedOn(owner, kiwi, id);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });

  test('an entry that went PENDING anyway (a lost response): Accept is still refused, Decline only', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let lost = false;
    const loseFirstAnswer: Interceptor = (next) => async (req) => {
      if (req.method.name === 'RequestJoin' && !lost) {
        lost = true;
        await next(req);
        throw new ConnectError('The answer was lost.', Code.Unavailable);
      }
      // Its entry stays, as if leaving didn't get through either.
      if (req.method.name === 'LeaveClipboards') {
        throw new ConnectError('The call dropped.', Code.Unavailable);
      }
      return next(req);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: loseFirstAnswer });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.error).toBe('failed'),
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.PENDING),
    );
    await vi.waitFor(() =>
      expect(
        clipboardOf(kiwi, id).clipboard.members.some(
          (m) => m.status === Member_Status.PENDING,
        ),
      ).toBe(true),
    );
    await expect(kiwi.acceptInvite(id)).rejects.toThrow();
    await world.clock.advance(MINUTE);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
    expect(clipboardOf(kiwi, id).join?.error).toBe('failed');
  });
});

describe('Accept refused by the API', () => {
  test("at the invited tab's clipboard limit: the card shows it, keeps the code, and Accept works once it's free", async () => {
    const { owner, kiwi, id } = await scene();
    const own = await kiwi.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    const shown = await revealedOn(owner, kiwi, id);

    await expect(kiwi.acceptInvite(id)).resolves.toBeUndefined();
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'revealed',
      checkCode: shown,
      error: 'clipboard-limit',
      how: 'invite',
    });

    await kiwi.close(own);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toEqual({
        phase: 'joined',
        checkCode: shown,
        how: 'invite',
      }),
    );
  });

  test.each([
    [ClipboardError_Reason.FULL, 'full'],
    [ClipboardError_Reason.OWNER_INACTIVE, 'owner-inactive'],
    [ClipboardError_Reason.CLIPBOARD_LIMIT, 'clipboard-limit'],
  ] as const)('refused with reason %i: the card shows %s', async (r, error) => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const refuse: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'AcceptJoin') {
        return next(req);
      }
      throw new ConnectError('Refused.', Code.FailedPrecondition, undefined, [
        { desc: ClipboardErrorSchema, value: { reason: r } },
      ]);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: refuse });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);

    await kiwi.acceptInvite(id);
    expect(clipboardOf(kiwi, id).join).toMatchObject({
      phase: 'revealed',
      error,
    });
    expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.PENDING);
  });

  test('refused as closed: the join ends as closed, without waiting for a snapshot', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const refuse: Interceptor = (next) => async (req) => {
      if (req.method.name !== 'AcceptJoin') {
        return next(req);
      }
      throw new ConnectError('Closed.', Code.FailedPrecondition, undefined, [
        {
          desc: ClipboardErrorSchema,
          value: { reason: ClipboardError_Reason.CLOSED },
        },
      ]);
    };
    const kiwi = await open(world, 'Kiwi', { intercept: refuse });
    const id = await owner.startClipboard([]);
    await owner.invite(deviceIdOf(kiwi), id);
    const shown = await revealedOn(owner, kiwi, id);

    await expect(kiwi.acceptInvite(id)).resolves.toBeUndefined();
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'ended',
      checkCode: shown,
      error: 'closed',
      how: 'invite',
    });
    // Over: Accept doesn't send it again.
    await expect(kiwi.acceptInvite(id)).rejects.toThrow();
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });
});

describe("the owner tab's Let in", () => {
  test('only for an accepted invite: not before, and approve never takes an invite', async () => {
    const { owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    const memberId = rowOf(owner, id, kiwi).member.id;
    await expect(owner.letIn(id, memberId)).rejects.toThrow(
      "This device isn't waiting for approval.",
    );
    await expect(owner.approve(id, memberId)).rejects.toThrow(
      "This device isn't waiting for approval.",
    );
    expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(false);
  });

  test("the invited tab's code goes for good once an item of the owner's opens, not before", async () => {
    const { world, owner, kiwi, id } = await scene();
    await owner.addItems(id, [{ kind: 'text', text: 'hello' }]);
    await owner.invite(deviceIdOf(kiwi), id);
    const shown = await revealedOn(owner, kiwi, id);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );
    // The owner still compares it: both screens show it until Let in.
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join).toEqual({
        phase: 'joined',
        checkCode: shown,
        how: 'invite',
      }),
    );

    await owner.letIn(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).items[0]?.readable).toBe(true),
    );
    expect(clipboardOf(kiwi, id).join).toEqual({
      phase: 'joined',
      how: 'invite',
    });

    // Deleting the item doesn't bring it back.
    const itemId = clipboardOf(owner, id).items[0]!.item.id;
    await until(world.clock, () =>
      expect(clipboardOf(owner, id).items[0]?.item.state).toBe(
        Item_State.READY,
      ),
    );
    await owner.deleteItem(itemId);
    await until(world.clock, () =>
      expect(clipboardOf(kiwi, id).items[0]?.item.state).toBe(
        Item_State.DELETED,
      ),
    );
    expect(clipboardOf(kiwi, id).join?.checkCode).toBeUndefined();
  });

  test('never for a key that does not match: the tab removes it', async () => {
    const { world, owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await kiwi.acceptInvite(id);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(true),
    );
    const memberId = rowOf(owner, id, kiwi).member.id;
    const other = await generateClipboardKeyPair();
    world.server.debug.patchMember(id, memberId, {
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).warning).toBe('key-mismatch'),
    );
    expect(rowOf(owner, id, kiwi).awaitingLetIn).toBe(false);
    await expect(owner.letIn(id, memberId)).rejects.toThrow(
      "The device's key doesn't match the one it committed to.",
    );
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.REMOVED),
    );
    await vi.waitFor(() => expect(clipboardOf(kiwi, id).role).toBe('none'));
  });
});

describe('several invites at once', () => {
  /** Two owners on Kiwi's network, each with a clipboard. */
  async function twoOwners() {
    const world = createTestWorld();
    const mango = await open(world, 'Mango');
    const papaya = await open(world, 'Papaya');
    const kiwi = await open(world, 'Kiwi');
    const first = await mango.startClipboard([]);
    const second = await papaya.startClipboard([]);
    return { world, mango, papaya, kiwi, first, second };
  }

  test('a second invite while the first is undecided starts by itself and shows its code', async () => {
    const { mango, papaya, kiwi, first, second } = await twoOwners();
    await mango.invite(deviceIdOf(kiwi), first);
    await revealedOn(mango, kiwi, first);
    await papaya.invite(deviceIdOf(kiwi), second);
    await revealedOn(papaya, kiwi, second);
    // The first still waits for its user, with its code.
    expect(clipboardOf(kiwi, first).join?.phase).toBe('revealed');
  });

  test('one the API ended holds back none after it', async () => {
    const { mango, papaya, kiwi, first, second } = await twoOwners();
    await mango.invite(deviceIdOf(kiwi), first);
    await revealedOn(mango, kiwi, first);
    await mango.cancelInvite(first, rowOf(mango, first, kiwi).member.id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, first).join?.error).toBe('cancelled'),
    );
    await papaya.invite(deviceIdOf(kiwi), second);
    await revealedOn(papaya, kiwi, second);
  });

  test('two that came while hidden both start once visible', async () => {
    const { world, mango, papaya, kiwi, first, second } = await twoOwners();
    kiwi.setVisible(false);
    await mango.invite(deviceIdOf(kiwi), first);
    await papaya.invite(deviceIdOf(kiwi), second);
    await vi.waitFor(() => {
      expect(clipboardOf(kiwi, first).join?.phase).toBe('committing');
      expect(clipboardOf(kiwi, second).join?.phase).toBe('committing');
    });
    expect(world.server.debug.calls('RequestJoin')).toBe(0);
    kiwi.setVisible(true);
    await revealedOn(mango, kiwi, first);
    await revealedOn(papaya, kiwi, second);
  });

  test('the engine has no Show check code', async () => {
    const { kiwi } = await twoOwners();
    expect('showCheckCode' in kiwi).toBe(false);
  });
});
