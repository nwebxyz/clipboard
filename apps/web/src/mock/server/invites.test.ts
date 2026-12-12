import { Code } from '@connectrpc/connect';
import {
  generateClipboardKeyPair,
  generateOwnerNonce,
  keyCommitment,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import {
  type RawDevice,
  type RawTab,
  rejection,
  setup,
} from '../testing/raw.js';
import { PRESENCE_TTL_MS } from './stream.js';

/* The mock's InviteDevice and the invite's way in, called directly. */

const NETWORK = '192.0.2.1';
const ELSEWHERE = '198.51.100.7';

function reason(err: Awaited<ReturnType<typeof rejection>>) {
  return err.findDetails(ClipboardErrorSchema)[0]?.reason;
}

/** The latest snapshot of clipboard `id` a tab's stream brought. */
function lastSeen(tab: RawTab, id: string): Clipboard | undefined {
  return tab.clipboardEvents().findLast((c) => c.id === id);
}

/** A clipboard owned by one tab, and Kiwi online on the same network. */
async function scene() {
  const s = setup();
  const owner = s.device();
  const ownerTab = await owner.tab();
  const c = await owner.start(ownerTab.streamId);
  const kiwi = s.device();
  const kiwiTab = await kiwi.tab();
  const kiwiId = await kiwi.deviceId();
  const at = { clipboardId: c.id, streamId: ownerTab.streamId };
  const invite = (deviceId = kiwiId) =>
    owner.clipboards.inviteDevice({ ...at, deviceId });
  const answer = (memberId: string) =>
    owner.clipboards.answerJoin({
      ...at,
      memberId,
      ownerNonce: generateOwnerNonce(),
    });
  const ownerSide = {
    accept: (memberId: string) =>
      owner.clipboards.acceptJoin({ ...at, memberId }),
    decline: (memberId: string) =>
      owner.clipboards.declineJoin({ ...at, memberId }),
    view: () =>
      owner.clipboards.extendClipboard({
        id: c.id,
        streamId: ownerTab.streamId,
      }),
  };

  /** One tab of the invited device: commit, reveal, accept, decline. */
  async function side(device: RawDevice, tab: RawTab) {
    const keyPair = await generateClipboardKeyPair();
    const commitment = await keyCommitment(c.id, keyPair.publicKey);
    const where = { clipboardId: c.id, streamId: tab.streamId };
    return {
      commit: () =>
        device.clipboards.requestJoin({
          ...where,
          keyCommitment: commitment,
          keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        }),
      reveal: (memberId: string) =>
        device.clipboards.revealJoin({
          ...where,
          memberId,
          publicKey: keyPair.publicKey,
        }),
      accept: (memberId: string) =>
        device.clipboards.acceptJoin({ ...where, memberId }),
      decline: (memberId: string) =>
        device.clipboards.declineJoin({ ...where, memberId }),
    };
  }

  /** Kiwi's tab commits, the owner answers and Kiwi reveals. */
  async function revealedInvite(tab = kiwiTab) {
    const memberId = idOf(await invite());
    const k = await side(kiwi, tab);
    await k.commit();
    await answer(memberId);
    await k.reveal(memberId);
    return { ...k, memberId };
  }

  return {
    ...s,
    owner,
    ownerTab,
    c,
    kiwi,
    kiwiTab,
    kiwiId,
    invite,
    answer,
    ...ownerSide,
    side,
    revealedInvite,
  };
}

function idOf(view: Clipboard): string {
  const m = view.members.at(-1);
  if (!m) throw new Error('no entry in the view');
  return m.id;
}

describe('InviteDevice', () => {
  test('adds an invited entry, which every tab of the device gets, even one opened later', async () => {
    const { kiwi, kiwiTab, kiwiId, c, invite } = await scene();
    const view = await invite();
    expect(view.members).toHaveLength(1);
    expect(view.members[0]).toMatchObject({
      deviceId: kiwiId,
      status: Member_Status.INVITED,
      via: Member_Via.INVITE,
      publicIp: NETWORK,
      keyCommitment: new Uint8Array(),
    });
    await vi.waitFor(() =>
      expect(lastSeen(kiwiTab, c.id)).toMatchObject({
        viewer: Clipboard_Viewer.MEMBER,
        ownerPublicKey: c.ownerPublicKey,
      }),
    );
    expect(lastSeen(kiwiTab, c.id)?.members[0]?.publicIp).toBeUndefined();
    const later = await kiwi.tab();
    await vi.waitFor(() =>
      expect(lastSeen(later, c.id)?.members[0]?.status).toBe(
        Member_Status.INVITED,
      ),
    );
  });

  test('a device already in it changes nothing', async () => {
    const { invite } = await scene();
    const first = idOf(await invite());
    const again = await invite();
    expect(again.members.map((m) => m.id)).toEqual([first]);
  });

  test('refuses a device on another network, one offline, and the owner device', async () => {
    const { device, owner, invite } = await scene();
    const away = device(undefined, ELSEWHERE);
    await away.tab();
    const elsewhere = await rejection(invite(await away.deviceId()));
    expect(elsewhere.code).toBe(Code.FailedPrecondition);
    expect(reason(elsewhere)).toBe(ClipboardError_Reason.NOT_ON_NETWORK);
    const offline = device();
    const unseen = await rejection(invite(await offline.deviceId()));
    expect(reason(unseen)).toBe(ClipboardError_Reason.NOT_ON_NETWORK);
    const self = await rejection(invite(await owner.deviceId()));
    expect(self.code).toBe(Code.InvalidArgument);
  });

  test('only the owner tab invites', async () => {
    const { owner, c, kiwiId } = await scene();
    const otherTab = await owner.tab();
    const err = await rejection(
      owner.clipboards.inviteDevice({
        clipboardId: c.id,
        streamId: otherTab.streamId,
        deviceId: kiwiId,
      }),
    );
    expect(err.code).toBe(Code.PermissionDenied);
  });

  test('refuses past CLIPBOARD_MAX_PENDING, and when the clipboard is full', async () => {
    const s = await scene();
    for (let i = 0; i < 19; i++) {
      const d = s.device();
      await d.tab();
      await s.invite(await d.deviceId());
    }
    await s.invite();
    const late = s.device();
    await late.tab();
    const many = await rejection(s.invite(await late.deviceId()));
    expect(reason(many)).toBe(ClipboardError_Reason.TOO_MANY_REQUESTS);

    const t = await scene();
    for (let i = 0; i < 3; i++) {
      const d = t.device();
      const tab = await d.tab();
      const memberId = idOf(await t.invite(await d.deviceId()));
      const k = await t.side(d, tab);
      await k.commit();
      await t.answer(memberId);
      await k.reveal(memberId);
      await k.accept(memberId);
    }
    const full = await rejection(t.invite());
    expect(reason(full)).toBe(ClipboardError_Reason.FULL);
  });
});

describe("the invite's way in", () => {
  test('the first tab to commit holds it; the others see it open in another tab', async () => {
    const { kiwi, kiwiTab, c, invite, side } = await scene();
    const otherTab = await kiwi.tab();
    const memberId = idOf(await invite());
    const held = await (await side(kiwi, kiwiTab)).commit();
    expect(held.members[0]).toMatchObject({
      id: memberId,
      status: Member_Status.PENDING,
      via: Member_Via.INVITE,
    });
    await vi.waitFor(() =>
      expect(lastSeen(otherTab, c.id)?.viewer).toBe(Clipboard_Viewer.OTHER_TAB),
    );
    expect(lastSeen(otherTab, c.id)?.members).toEqual([]);
    const err = await rejection((await side(kiwi, otherTab)).commit());
    expect(reason(err)).toBe(ClipboardError_Reason.JOINED_ON_ANOTHER_TAB);
  });

  test('the invited tab accepts after its reveal; the owner tab may not', async () => {
    const { accept, revealedInvite } = await scene();
    const k = await revealedInvite();
    expect((await rejection(accept(k.memberId))).code).toBe(
      Code.PermissionDenied,
    );
    const joined = await k.accept(k.memberId);
    expect(joined.members[0]?.status).toBe(Member_Status.JOINED);
  });

  test("counts toward the invited tab's clipboard limit only when it accepts", async () => {
    const { server, kiwi, kiwiTab, kiwiId, revealedInvite } = await scene();
    const own = await kiwi.start(kiwiTab.streamId);
    const k = await revealedInvite();
    const streamIds = () =>
      server.debug.streams(kiwiId).flatMap((s) => s.clipboardIds);
    expect(streamIds()).toEqual([own.id]);
    const err = await rejection(k.accept(k.memberId));
    expect(reason(err)).toBe(ClipboardError_Reason.CLIPBOARD_LIMIT);
  });

  test('any tab of the device declines while it is only invited; the owner withdraws it', async () => {
    const { kiwi, kiwiTab, invite, decline, side } = await scene();
    const otherTab = await kiwi.tab();
    const declined = idOf(await invite());
    const view = await (await side(kiwi, otherTab)).decline(declined);
    expect(view.members[0]?.status).toBe(Member_Status.DECLINED);

    const withdrawn = idOf(await invite());
    expect(withdrawn).not.toBe(declined);
    await (await side(kiwi, kiwiTab)).commit();
    const after = await decline(withdrawn);
    expect(after.members.find((m) => m.id === withdrawn)?.status).toBe(
      Member_Status.CANCELLED,
    );
  });

  test('ends when the invited device has had no open stream for PRESENCE_TTL', async () => {
    const { server, clock, kiwi, kiwiTab, kiwiId, invite, view } =
      await scene();
    const memberId = idOf(await invite());
    const statusOf = async () =>
      (await view()).members.find((m) => m.id === memberId)?.status;
    const offline = () =>
      vi.waitFor(() => expect(server.debug.streams(kiwiId)).toEqual([]));

    // Back within PRESENCE_TTL: the invite stays.
    kiwiTab.abort.abort();
    await offline();
    await clock.advance(PRESENCE_TTL_MS - 1);
    const back = await kiwi.tab();
    await clock.advance(PRESENCE_TTL_MS);
    expect(await statusOf()).toBe(Member_Status.INVITED);

    back.abort.abort();
    await offline();
    await clock.advance(PRESENCE_TTL_MS - 1);
    expect(await statusOf()).toBe(Member_Status.INVITED);
    await clock.advance(1);
    expect(await statusOf()).toBe(Member_Status.CANCELLED);
  });
});
