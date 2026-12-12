import { clone, create } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { randomBytes } from '@clipboard/crypto';
import {
  type AnswerJoinRequest,
  type Clipboard,
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardSchema,
  type DeclineJoinRequest,
  type Event,
  EventSchema,
  Member_Status,
  MemberSchema,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world.js';
import { clipboardOf } from './testing/engine.js';
import { CHECK_CODE, joinAndReveal, rowOf } from './testing/joining.js';
import type { Engine } from './types.js';

/*
 * The tab decides which clipboards it owns, never the server's `viewer`
 * (docs/transfer-protocol.md: "The owner's tab knows which clipboards it
 * owns, so the server can't make up more"). A joining tab never acts as an
 * owner, and a closed clipboard never comes back.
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

/** What a dishonest stream did, and what the tab sent back. */
interface Tamper {
  /** Returns the snapshot to send instead, or undefined to pass it on. */
  edit: (c: Clipboard) => Clipboard | undefined;
  /** Snapshots sent edited. */
  edited: number;
  /** Member IDs of the AnswerJoin calls the tab made. */
  answered: string[];
  /** Member IDs of the DeclineJoin calls the tab made. */
  declined: string[];
}

function tamper(edit: Tamper['edit']): Tamper {
  return { edit, edited: 0, answered: [], declined: [] };
}

/** Rewrites the tab's stream snapshots and records its join calls. */
function dishonest(t: Tamper): Interceptor {
  return (next) => async (req) => {
    if (!req.stream && req.method.name === 'AnswerJoin') {
      t.answered.push((req.message as AnswerJoinRequest).memberId);
    }
    if (!req.stream && req.method.name === 'DeclineJoin') {
      t.declined.push((req.message as DeclineJoinRequest).memberId);
    }
    const res = await next(req);
    if (!res.stream || req.method.name !== 'Subscribe') return res;
    const source = res.message as AsyncIterable<Event>;
    async function* edited() {
      for await (const e of source) {
        const c = e.event.case === 'clipboard' ? e.event.value : undefined;
        const next = c && t.edit(clone(ClipboardSchema, c));
        if (next === undefined) {
          yield e;
          continue;
        }
        t.edited++;
        yield create(EventSchema, {
          event: { case: 'clipboard', value: next },
        });
      }
    }
    return { ...res, message: edited() };
  };
}

/** A pending entry the server made up, its commitment random. */
const madeUp = (n: number) =>
  create(MemberSchema, {
    id: `made-up-${n}`,
    deviceId: `made-up-device-${n}`,
    status: Member_Status.PENDING,
    keyCommitment: randomBytes(32),
  });

describe('a server that says this tab owns a clipboard it joins', () => {
  test('gets no answer from it, and no approval', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let flip = false;
    const t = tamper((c) =>
      flip ? { ...c, viewer: Clipboard_Viewer.OWNER } : undefined,
    );
    const kiwi = await open(world, 'Kiwi', dishonest(t));
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    const shown = await joinAndReveal(kiwi, id, code);
    const memberId = rowOf(owner, id, kiwi).member.id;

    // From now on Kiwi's stream calls Kiwi the owner, its own entry waiting.
    flip = true;
    await owner.extend(id);
    await vi.waitFor(() => expect(t.edited).toBeGreaterThan(0));
    await world.clock.advance(SECOND);

    expect(t.answered).toEqual([]);
    const card = clipboardOf(kiwi, id);
    expect(card.role).toBe('member');
    expect(card.join).toMatchObject({ phase: 'revealed', checkCode: shown });
    await expect(kiwi.approve(id, memberId)).rejects.toMatchObject({
      reason: 'not-owner',
    });
    await expect(kiwi.reject(id, memberId)).rejects.toMatchObject({
      reason: 'not-owner',
    });
    await expect(kiwi.showCheckCode(id, memberId)).rejects.toMatchObject({
      reason: 'not-owner',
    });
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
    expect(t.declined).toEqual([]);

    // Told the truth again, the join goes on.
    flip = false;
    await owner.approve(id, memberId);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).join?.phase).toBe('joined'),
    );
    expect(t.answered).toEqual([]);
  });

  test('never runs the owner side, whatever entries it shows', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let viewer: Clipboard_Viewer | undefined;
    const t = tamper((c) =>
      viewer === undefined
        ? undefined
        : { ...c, viewer, members: [...c.members, madeUp(1), madeUp(2)] },
    );
    const kiwi = await open(world, 'Kiwi', dishonest(t));
    const id = await owner.startClipboard([]);
    await joinAndReveal(kiwi, id, clipboardOf(owner, id).clipboard.code);

    // Waiting entries of other devices in its own view, then in an owner's.
    for (const v of [Clipboard_Viewer.MEMBER, Clipboard_Viewer.OWNER]) {
      viewer = v;
      const before = t.edited;
      await owner.extend(id);
      await vi.waitFor(() => expect(t.edited).toBeGreaterThan(before));
      await world.clock.advance(SECOND);
    }

    expect(t.answered).toEqual([]);
    expect(t.declined).toEqual([]);
    const card = clipboardOf(kiwi, id);
    expect(card.role).toBe('member');
    for (const row of card.members) {
      expect(row.needsClick).toBe(false);
      expect(row.checkCode).toBeUndefined();
      expect(row.warning).toBeUndefined();
    }
    await expect(kiwi.showCheckCode(id, 'made-up-1')).rejects.toMatchObject({
      reason: 'not-owner',
    });
  });

  test('a lookup that names the tab the owner shows a stranger its card', async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    const t = tamper(() => undefined);
    // The lookup answer, too, says Kiwi owns the clipboard.
    const ownerLookup: Interceptor = (next) => async (req) => {
      const res = await next(req);
      if (res.stream || req.method.name !== 'LookupClipboard') return res;
      const message = { ...res.message, viewer: Clipboard_Viewer.OWNER };
      return { ...res, message };
    };
    const kiwi = await open(world, 'Kiwi', (next) =>
      ownerLookup(dishonest(t)(next)),
    );
    const id = await owner.startClipboard([]);
    const roles = new Set<string>();
    kiwi.subscribe(() => {
      const c = kiwi.getState().clipboards.find((x) => x.clipboard.id === id);
      if (c) roles.add(c.role);
    });

    const code = clipboardOf(owner, id).clipboard.code;
    await joinAndReveal(kiwi, id, code);
    expect([...roles]).toEqual(['none', 'member']);
    expect(t.answered).toEqual([]);
  });
});

describe('a clipboard this tab owned that a snapshot closed', () => {
  test('stays closed, and no entry is answered a second time', async () => {
    const world = createTestWorld();
    let closeNext = false;
    let closed = false;
    let afterClose = 0;
    const t = tamper((c) => {
      if (closed) afterClose++;
      if (!closeNext) return undefined;
      closeNext = false;
      closed = true;
      return {
        ...c,
        state: Clipboard_State.CLOSED,
        closeReason: Clipboard_CloseReason.BY_OWNER,
      };
    });
    const owner = await open(world, 'Mango', dishonest(t));
    const kiwi = await open(world, 'Kiwi');
    const lychee = await open(world, 'Lychee');
    const id = await owner.startClipboard([]);
    const code = clipboardOf(owner, id).clipboard.code;
    await joinAndReveal(kiwi, id, code);
    await vi.waitFor(() =>
      expect(rowOf(owner, id, kiwi).checkCode).toMatch(CHECK_CODE),
    );
    const memberId = rowOf(owner, id, kiwi).member.id;
    expect(t.answered).toEqual([memberId]);

    // The server closes it on the owner tab only, then sends it open again,
    // with the owner's viewer and Kiwi's answered entry still waiting.
    closeNext = true;
    await owner.extend(id);
    await vi.waitFor(() =>
      expect(clipboardOf(owner, id).clipboard.state).toBe(
        Clipboard_State.CLOSED,
      ),
    );
    await lychee.joinByCode(formatCode(code));
    await vi.waitFor(() => expect(afterClose).toBeGreaterThan(0));
    await world.clock.advance(SECOND);

    expect(t.answered).toEqual([memberId]);
    const card = clipboardOf(owner, id);
    expect(card.clipboard.state).toBe(Clipboard_State.CLOSED);
    expect(card.members.every((m) => m.checkCode === undefined)).toBe(true);
    await expect(owner.approve(id, memberId)).rejects.toMatchObject({
      reason: 'not-owner',
    });
    expect(world.server.debug.calls('AcceptJoin')).toBe(0);
  });

  test("a joining tab's closed card stays closed too", async () => {
    const world = createTestWorld();
    const owner = await open(world, 'Mango');
    let closeNext = false;
    let closed = false;
    let afterClose = 0;
    const t = tamper((c) => {
      if (closed) afterClose++;
      if (!closeNext) return undefined;
      closeNext = false;
      closed = true;
      return {
        ...c,
        state: Clipboard_State.CLOSED,
        closeReason: Clipboard_CloseReason.BY_OWNER,
      };
    });
    const kiwi = await open(world, 'Kiwi', dishonest(t));
    const id = await owner.startClipboard([]);
    await joinAndReveal(kiwi, id, clipboardOf(owner, id).clipboard.code);

    // Closed on Kiwi's stream only; the real, open snapshots follow.
    closeNext = true;
    await owner.extend(id);
    await vi.waitFor(() =>
      expect(clipboardOf(kiwi, id).clipboard.state).toBe(
        Clipboard_State.CLOSED,
      ),
    );
    await owner.approve(id, rowOf(owner, id, kiwi).member.id);
    await vi.waitFor(() => expect(afterClose).toBeGreaterThan(0));
    await world.clock.advance(SECOND);

    const card = clipboardOf(kiwi, id);
    expect(card.clipboard.state).toBe(Clipboard_State.CLOSED);
    expect(card.join?.phase).not.toBe('joined');
    expect(world.server.debug.calls('RevealJoin')).toBe(1);
  });
});
