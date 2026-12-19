import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Code } from '@connectrpc/connect';
import { PRESENCE_TTL, SIGNATURE_MAX_SIZE } from '@clipboard/config';
import {
  generateClipboardKeyPair,
  generateOwnerNonce,
  keyCommitment,
  randomBytes,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { rejection, setup } from '../testing/raw';

/* The mock's joining RPCs, called directly: their order, checks and errors. */

const MINUTE = 60_000;

/** A clipboard owned by one tab, and joining tabs on other devices. */
async function scene() {
  const s = setup();
  const owner = s.device();
  const ownerTab = await owner.tab();
  const c = await owner.start(ownerTab.streamId);
  const ownerCalls = {
    answer: (memberId: string, ownerNonce = generateOwnerNonce()) =>
      owner.clipboards.answerJoin({
        clipboardId: c.id,
        streamId: ownerTab.streamId,
        memberId,
        ownerNonce,
      }),
    accept: (memberId: string) =>
      owner.clipboards.acceptJoin({
        clipboardId: c.id,
        streamId: ownerTab.streamId,
        memberId,
      }),
    decline: (memberId: string) =>
      owner.clipboards.declineJoin({
        clipboardId: c.id,
        streamId: ownerTab.streamId,
        memberId,
      }),
    remove: (memberId: string) =>
      owner.clipboards.removeMember({
        clipboardId: c.id,
        streamId: ownerTab.streamId,
        memberId,
      }),
  };

  async function joiner(device = s.device()) {
    const tab = await device.tab();
    const keyPair = await generateClipboardKeyPair();
    const commitment = await keyCommitment(c.id, keyPair.publicKey);
    const at = { streamId: tab.streamId, clipboardId: c.id };
    const request = (code: string | undefined = c.code) =>
      device.clipboards.requestJoin({
        ...at,
        keyCommitment: commitment,
        keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        code,
      });
    const reveal = (memberId: string, publicKey = keyPair.publicKey) =>
      device.clipboards.revealJoin({ ...at, memberId, publicKey });
    const decline = (memberId: string) =>
      device.clipboards.declineJoin({ ...at, memberId });
    return { device, tab, keyPair, commitment, request, reveal, decline };
  }

  /** Requests, answers and reveals: the entry is ready to accept. */
  async function revealed() {
    const j = await joiner();
    const memberId = idOf(await j.request());
    await ownerCalls.answer(memberId);
    await j.reveal(memberId);
    return { ...j, memberId };
  }

  return { ...s, owner, ownerTab, c, ...ownerCalls, joiner, revealed };
}

function idOf(view: Clipboard): string {
  const [m] = view.members;
  if (!m) {
    throw new Error('no entry in the view');
  }
  return m.id;
}

function reason(err: Awaited<ReturnType<typeof rejection>>) {
  return err.findDetails(ClipboardErrorSchema)[0]?.reason;
}

describe('LookupClipboard', () => {
  test('returns only what a stranger may see, for the code as typed', async () => {
    const { device, c } = await scene();
    const kiwi = device();
    const tab = await kiwi.tab();
    const found = await kiwi.clipboards.lookupClipboard({
      code: formatCode(c.code).toLowerCase(),
      streamId: tab.streamId,
    });
    expect(found).toMatchObject({
      id: c.id,
      code: c.code,
      ownerPublicKey: c.ownerPublicKey,
      ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      state: Clipboard_State.OPEN,
      viewer: Clipboard_Viewer.NONE,
      maxDevices: 3,
      members: [],
    });
    expect(found.owner?.deviceId).toBe(c.owner?.deviceId);
    expect(found.idleExpiresAt).toBeUndefined();
    expect(found.createdAt).toBeUndefined();
  });

  test('an unknown code is bare not_found; a replaced or closed one is CLOSED', async () => {
    const { device, owner, ownerTab, c } = await scene();
    const kiwi = device();
    const tab = await kiwi.tab();
    const lookup = (code: string) =>
      kiwi.clipboards.lookupClipboard({ code, streamId: tab.streamId });
    const unknown = await rejection(
      lookup(c.code === 'ABCDEF' ? 'ABCDEG' : 'ABCDEF'),
    );
    expect(unknown.code).toBe(Code.NotFound);
    expect(reason(unknown)).toBeUndefined();

    const next = await owner.clipboards.createClipboardCode({
      id: c.id,
      streamId: ownerTab.streamId,
    });
    const replaced = await rejection(lookup(c.code));
    expect(replaced.code).toBe(Code.FailedPrecondition);
    expect(reason(replaced)).toBe(ClipboardError_Reason.CLOSED);

    await owner.clipboards.closeClipboard({
      id: c.id,
      streamId: ownerTab.streamId,
    });
    expect(reason(await rejection(lookup(next.code)))).toBe(
      ClipboardError_Reason.CLOSED,
    );
  });
});

describe('the three steps', () => {
  test('commit, answer, reveal and accept, each only in its turn', async () => {
    const { clock, c, joiner, answer, accept } = await scene();
    const j = await joiner();
    const view = await j.request();
    expect(view.viewer).toBe(Clipboard_Viewer.MEMBER);
    const memberId = idOf(view);
    expect(view.members[0]).toMatchObject({
      status: Member_Status.PENDING,
      via: Member_Via.CODE,
      keyCommitment: j.commitment,
      publicKey: new Uint8Array(),
      ownerNonce: new Uint8Array(),
    });
    expect(view.members[0]?.publicIp).toBeUndefined();

    // Nothing to reveal before the answer, nothing to accept before the reveal.
    expect((await rejection(j.reveal(memberId))).code).toBe(
      Code.FailedPrecondition,
    );
    expect((await rejection(accept(memberId))).code).toBe(
      Code.FailedPrecondition,
    );
    // Only the owner tab answers, once.
    const notOwner = await rejection(
      j.device.clipboards.answerJoin({
        clipboardId: c.id,
        streamId: j.tab.streamId,
        memberId,
        ownerNonce: generateOwnerNonce(),
      }),
    );
    expect(notOwner.code).toBe(Code.PermissionDenied);
    const nonce = generateOwnerNonce();
    const answered = await answer(memberId, nonce);
    expect(answered.members[0]?.ownerNonce).toEqual(nonce);
    expect(answered.members[0]?.publicIp).toBe('192.0.2.1');
    await answer(memberId, nonce);
    expect((await rejection(answer(memberId))).code).toBe(
      Code.FailedPrecondition,
    );

    // The key must be the one committed to.
    const other = await generateClipboardKeyPair();
    expect((await rejection(j.reveal(memberId, other.publicKey))).code).toBe(
      Code.InvalidArgument,
    );
    const shown = await j.reveal(memberId);
    expect(shown.members[0]?.publicKey).toEqual(j.keyPair.publicKey);

    await clock.advance(MINUTE);
    const joined = await accept(memberId);
    expect(joined.members[0]?.status).toBe(Member_Status.JOINED);
    // A device joining is activity.
    expect(timestampMs(joined.idleExpiresAt!)).toBe(11 * MINUTE);
  });

  test('only the tab holding the entry reveals', async () => {
    const { c, joiner, answer } = await scene();
    const j = await joiner();
    const memberId = idOf(await j.request());
    await answer(memberId);
    const otherTab = await j.device.tab();
    const err = await rejection(
      j.device.clipboards.revealJoin({
        clipboardId: c.id,
        streamId: otherTab.streamId,
        memberId,
        publicKey: j.keyPair.publicKey,
      }),
    );
    expect(err.code).toBe(Code.PermissionDenied);
  });
});

describe('signatures', () => {
  test('of at most SIGNATURE_MAX_SIZE bytes, from @clipboard/config, at CreateClipboard and RevealJoin', async () => {
    const { device, c, joiner, answer } = await scene();
    const other = device();
    const otherTab = await other.tab();
    const { publicKey } = await generateClipboardKeyPair();
    const createWith = (ownerKeySignature: Uint8Array) =>
      other.clipboards.createClipboard({
        streamId: otherTab.streamId,
        ownerPublicKey: publicKey,
        ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        ownerKeySignature,
      });
    expect(
      (await rejection(createWith(randomBytes(SIGNATURE_MAX_SIZE + 1)))).code,
    ).toBe(Code.InvalidArgument);
    const created = await createWith(randomBytes(SIGNATURE_MAX_SIZE));
    expect(created.ownerKeySignature).toHaveLength(SIGNATURE_MAX_SIZE);

    const j = await joiner();
    const memberId = idOf(await j.request());
    await answer(memberId);
    const revealWith = (keySignature: Uint8Array) =>
      j.device.clipboards.revealJoin({
        streamId: j.tab.streamId,
        clipboardId: c.id,
        memberId,
        publicKey: j.keyPair.publicKey,
        keySignature,
      });
    expect(
      (await rejection(revealWith(randomBytes(SIGNATURE_MAX_SIZE + 1)))).code,
    ).toBe(Code.InvalidArgument);
    const shown = await revealWith(randomBytes(SIGNATURE_MAX_SIZE));
    expect(shown.members[0]?.keySignature).toHaveLength(SIGNATURE_MAX_SIZE);
  });
});

describe('RequestJoin', () => {
  test('refuses the owner device, a wrong code and a malformed commitment', async () => {
    const { owner, c, joiner } = await scene();
    const ownerAgain = await joiner(owner);
    expect((await rejection(ownerAgain.request())).code).toBe(
      Code.PermissionDenied,
    );
    const j = await joiner();
    const wrong = await rejection(j.request('ABCDEF'));
    expect(reason(wrong)).toBe(ClipboardError_Reason.CLOSED);
    const malformed = await rejection(
      j.device.clipboards.requestJoin({
        clipboardId: c.id,
        streamId: j.tab.streamId,
        keyCommitment: new Uint8Array(31),
        keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        code: c.code,
      }),
    );
    expect(malformed.code).toBe(Code.InvalidArgument);
  });

  test('a repeat with the same commitment returns the entry; another commitment is refused', async () => {
    const { c, joiner } = await scene();
    const j = await joiner();
    const memberId = idOf(await j.request());
    expect(idOf(await j.request())).toBe(memberId);
    const err = await rejection(
      j.device.clipboards.requestJoin({
        clipboardId: c.id,
        streamId: j.tab.streamId,
        keyCommitment: new Uint8Array(32),
        keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        code: c.code,
      }),
    );
    expect(err.code).toBe(Code.FailedPrecondition);
  });

  test('another tab of the device: refused while the holder is open, else the old entry ends', async () => {
    const { owner, ownerTab, c, joiner } = await scene();
    const j = await joiner();
    const firstId = idOf(await j.request());
    const second = await joiner(j.device);
    const err = await rejection(second.request());
    expect(err.code).toBe(Code.AlreadyExists);
    expect(reason(err)).toBe(ClipboardError_Reason.JOINED_ON_ANOTHER_TAB);

    j.tab.abort.abort();
    await vi.waitFor(async () => {
      const view = await second.request();
      expect(view.members.map((m) => m.status)).toEqual([
        Member_Status.CANCELLED,
        Member_Status.PENDING,
      ]);
    });
    const ownerView = await owner.clipboards.extendClipboard({
      id: c.id,
      streamId: ownerTab.streamId,
    });
    expect(ownerView.members.find((m) => m.id === firstId)?.status).toBe(
      Member_Status.CANCELLED,
    );
  });

  test("a refused request changes nothing: a dead tab's entry ends only when the request goes on", async () => {
    const { owner, ownerTab, c, joiner } = await scene();
    const j = await joiner();
    const firstId = idOf(await j.request());
    j.tab.abort.abort();
    const second = await joiner(j.device);
    const statusOfFirst = async () =>
      (
        await owner.clipboards.extendClipboard({
          id: c.id,
          streamId: ownerTab.streamId,
        })
      ).members.find((m) => m.id === firstId)?.status;
    await vi.waitFor(async () => {
      const wrong = await rejection(second.request('ABCDEF'));
      expect(reason(wrong)).toBe(ClipboardError_Reason.CLOSED);
    });
    expect(await statusOfFirst()).toBe(Member_Status.PENDING);

    await second.request();
    expect(await statusOfFirst()).toBe(Member_Status.CANCELLED);
  });

  test('a joined entry of a dead tab frees its place for the same device', async () => {
    const s = await scene();
    for (let i = 0; i < 2; i++) {
      await s.accept((await s.revealed()).memberId);
    }
    const m = await s.revealed();
    await s.accept(m.memberId);
    m.tab.abort.abort();
    const again = await s.joiner(m.device);
    await vi.waitFor(async () => {
      const view = await again.request();
      expect(view.members.map((x) => x.status)).toEqual([
        Member_Status.LEFT,
        Member_Status.PENDING,
      ]);
    });
  });

  test('refuses while the owner is inactive, and when the clipboard is full', async () => {
    const s = await scene();
    for (let i = 0; i < 3; i++) {
      const { memberId } = await s.revealed();
      await s.accept(memberId);
    }
    const late = await s.joiner();
    const full = await rejection(late.request());
    expect(full.code).toBe(Code.ResourceExhausted);
    expect(reason(full)).toBe(ClipboardError_Reason.FULL);

    s.ownerTab.abort.abort();
    await vi.waitFor(async () => {
      const inactive = await rejection(late.request());
      expect(reason(inactive)).toBe(ClipboardError_Reason.OWNER_INACTIVE);
    });
  });

  test('past CLIPBOARD_MAX_PENDING waiting entries: TOO_MANY_REQUESTS', async () => {
    const { joiner } = await scene();
    for (let i = 0; i < 20; i++) {
      await (await joiner()).request();
    }
    const err = await rejection((await joiner()).request());
    expect(err.code).toBe(Code.ResourceExhausted);
    expect(reason(err)).toBe(ClipboardError_Reason.TOO_MANY_REQUESTS);
  });
});

describe('ending entries', () => {
  test('DeclineJoin: the owner rejects, the requester cancels; neither ends a member', async () => {
    const { joiner, decline, revealed, accept } = await scene();
    const a = await joiner();
    const aId = idOf(await a.request());
    expect((await decline(aId)).members.find((m) => m.id === aId)?.status).toBe(
      Member_Status.REJECTED,
    );
    const b = await joiner();
    const bId = idOf(await b.request());
    expect(idOfStatus(await b.decline(bId))).toBe(Member_Status.CANCELLED);
    // Ended is final.
    expect((await rejection(decline(bId))).code).toBe(Code.FailedPrecondition);

    const m = await revealed();
    await accept(m.memberId);
    expect((await rejection(decline(m.memberId))).code).toBe(
      Code.FailedPrecondition,
    );
  });

  test('RemoveMember ends a joined member only; ended entries go after PRESENCE_TTL', async () => {
    const { clock, revealed, remove, accept, owner, ownerTab, c } =
      await scene();
    const m = await revealed();
    expect((await rejection(remove(m.memberId))).code).toBe(
      Code.FailedPrecondition,
    );
    await accept(m.memberId);
    const removed = await remove(m.memberId);
    expect(removed.members[0]?.status).toBe(Member_Status.REMOVED);
    expect(removed.members[0]?.endedAt).toBeDefined();

    const extend = () =>
      owner.clipboards.extendClipboard({
        id: c.id,
        streamId: ownerTab.streamId,
      });
    await clock.advance(PRESENCE_TTL - 1);
    expect((await extend()).members).toHaveLength(1);
    await clock.advance(1);
    expect((await extend()).members).toEqual([]);
  });

  test('LeaveClipboards from a member tab: pending becomes cancelled, joined becomes left', async () => {
    const { joiner, revealed, accept, owner, ownerTab, c } = await scene();
    const w = await joiner();
    const wId = idOf(await w.request());
    const m = await revealed();
    await accept(m.memberId);
    for (const t of [w, m]) {
      await t.device.clipboards.leaveClipboards({
        streamId: t.tab.streamId,
        clipboardIds: [c.id],
      });
    }
    const view = await owner.clipboards.extendClipboard({
      id: c.id,
      streamId: ownerTab.streamId,
    });
    const statusOf = (id: string) =>
      view.members.find((x) => x.id === id)?.status;
    expect(statusOf(wId)).toBe(Member_Status.CANCELLED);
    expect(statusOf(m.memberId)).toBe(Member_Status.LEFT);
  });
});

function idOfStatus(view: Clipboard): Member_Status | undefined {
  return view.members[0]?.status;
}
