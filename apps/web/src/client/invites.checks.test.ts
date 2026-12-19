import type { Interceptor } from '@connectrpc/connect';
import { generateClipboardKeyPair } from '@clipboard/crypto';
import { Member_Status } from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world';
import { clipboardOf } from './testing/engine';
import { CHECK_CODE, deviceIdOf, rowOf } from './testing/joining';
import type { Engine, MemberView } from './types';

/*
 * The invite checks a dishonest server or a quick user could get around:
 * the owner tab never shows an invite member as in before Let in; a tab
 * hidden while it makes its key pair sends nothing; a second Accept doesn't
 * leave the joiner stuck.
 */

/** Holds the joiner's keyCommitment while `hold` is set: a start in the middle. */
const gate = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  entered: undefined as (() => void) | undefined,
  done: undefined as (() => void) | undefined,
}));

vi.mock('@clipboard/crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('@clipboard/crypto')>();
  return {
    ...real,
    async keyCommitment(...args: Parameters<typeof real.keyCommitment>) {
      gate.entered?.();
      if (gate.hold) {
        await gate.hold;
      }
      const commitment = await real.keyCommitment(...args);
      gate.done?.();
      return commitment;
    },
  };
});

const MINUTE = 60_000;

async function open(
  world: TestWorld,
  name: string,
  intercept?: Interceptor,
): Promise<Engine> {
  const engine = await world.device({ name, intercept });
  await vi.waitFor(() => expect(engine.getState().connection).toBe('open'));
  return engine;
}

/** Calls of `method` that never get a response, counted. */
function hang(method: string) {
  const seen = { calls: 0 };
  const intercept: Interceptor = (next) => (req) => {
    if (req.method.name !== method) {
      return next(req);
    }
    seen.calls++;
    return new Promise(() => undefined);
  };
  return { seen, intercept };
}

async function scene(kiwiIntercept?: Interceptor) {
  const world = createTestWorld();
  const owner = await open(world, 'Mango');
  const kiwi = await open(world, 'Kiwi', kiwiIntercept);
  const id = await owner.startClipboard([]);
  return { world, owner, kiwi, id };
}

async function revealedOn(owner: Engine, joiner: Engine, id: string) {
  await vi.waitFor(() =>
    expect(clipboardOf(joiner, id).join?.phase).toBe('revealed'),
  );
  const shown = clipboardOf(joiner, id).join?.checkCode;
  expect(shown).toMatch(CHECK_CODE);
  await vi.waitFor(() =>
    expect(rowOf(owner, id, joiner).checkCode).toBe(shown),
  );
}

/** An invite the owner answered, whose reveal never arrives. */
async function answeredInvite() {
  const reveal = hang('RevealJoin');
  const s = await scene(reveal.intercept);
  await s.owner.invite(deviceIdOf(s.kiwi), s.id);
  await vi.waitFor(() => expect(reveal.seen.calls).toBe(1));
  const memberId = rowOf(s.owner, s.id, s.kiwi).member.id;
  return { ...s, memberId };
}

describe("the owner tab's row for an invite it never let in", () => {
  test('a JOINED with no key: not approved, and Let in refuses', async () => {
    const { world, owner, kiwi, id, memberId } = await answeredInvite();
    world.server.debug.patchMember(id, memberId, {
      status: Member_Status.JOINED,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.JOINED),
    );
    expect(rowOf(owner, id, kiwi)).toMatchObject({
      warning: 'not-approved',
      awaitingLetIn: false,
    });
    await expect(owner.letIn(id, memberId)).rejects.toThrow(
      "The device hasn't sent its key yet.",
    );
  });

  test('never shows as in, not even while its key is being checked', async () => {
    const { world, owner, kiwi, id, memberId } = await answeredInvite();
    const rows: MemberView[] = [];
    owner.subscribe(() => {
      const row = clipboardOf(owner, id).members.find(
        (m) => m.member.deviceId === deviceIdOf(kiwi),
      );
      if (row) {
        rows.push(row);
      }
    });
    const other = await generateClipboardKeyPair();
    world.server.debug.patchMember(id, memberId, {
      status: Member_Status.JOINED,
      publicKey: other.publicKey,
    });
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).warning).toBe('key-mismatch'),
    );
    const joined = rows.filter((r) => r.member.status === Member_Status.JOINED);
    expect(joined.length).toBeGreaterThan(0);
    for (const r of joined) {
      expect(r.warning !== undefined || r.awaitingLetIn).toBe(true);
    }
  });
});

describe('an invited tab hidden while it makes its key pair', () => {
  test('sends nothing while hidden, and starts over once visible', async () => {
    const { world, owner, kiwi, id } = await scene();
    let release = () => undefined as void;
    gate.hold = new Promise<void>((r) => (release = r));
    const entered = new Promise<void>((r) => (gate.entered = r));
    const done = new Promise<void>((r) => (gate.done = r));
    try {
      await owner.invite(deviceIdOf(kiwi), id);
      await entered;
      kiwi.setVisible(false);
      gate.hold = undefined;
      gate.entered = undefined;
      release();
      await done;
      // Whatever the finished start would send goes out within this turn.
      await new Promise((r) => setImmediate(r));
      await world.clock.advance(MINUTE);
      expect(world.server.debug.calls('RequestJoin')).toBe(0);
      expect(rowOf(owner, id, kiwi).member.status).toBe(Member_Status.INVITED);
    } finally {
      gate.hold = undefined;
      gate.entered = undefined;
      gate.done = undefined;
    }
    kiwi.setVisible(true);
    await revealedOn(owner, kiwi, id);
    expect(world.server.debug.calls('RequestJoin')).toBe(1);
  });
});

describe('Accept clicked twice', () => {
  test('at once: one AcceptJoin, and the tab joins', async () => {
    const { world, owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    await Promise.all([kiwi.acceptInvite(id), kiwi.acceptInvite(id)]);
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
  });

  test('again before the JOINED arrives: no second call, and the tab joins', async () => {
    const { world, owner, kiwi, id } = await scene();
    await owner.invite(deviceIdOf(kiwi), id);
    await revealedOn(owner, kiwi, id);
    world.server.debug.holdEvents(true);
    await kiwi.acceptInvite(id);
    await expect(kiwi.acceptInvite(id)).resolves.toBeUndefined();
    expect(world.server.debug.calls('AcceptJoin')).toBe(1);
    world.server.debug.holdEvents(false);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
  });
});
