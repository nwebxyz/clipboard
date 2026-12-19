import { timestampMs } from '@bufbuild/protobuf/wkt';
import { generateOwnerNonce, keyCommitment } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  Member_Status,
  Member_Via,
  MemberState,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { Code } from '@connectrpc/connect';
import { afterEach, describe, expect, test } from 'vitest';
import { newDevice, type TestDevice } from '../../testing/callers';
import {
  createFrom,
  openTab,
  refusal,
  type TabOptions,
  type TestTab,
} from '../../testing/clipboardCalls';
import { startServicesApi, type ServicesApi } from '../../testing/harness';
import { newId } from './rules';

/*
 * Joining through the real service (docs/joining.md): a lookup, the three
 * steps, accepting and declining, removing, invites, and every refusal.
 */

let api: ServicesApi | undefined;
const tabs: TestTab[] = [];
afterEach(async () => {
  for (const tab of tabs.splice(0)) {
    await tab.close();
  }
  await api?.close();
  api = undefined;
});

async function start(env?: Record<string, string>) {
  api = await startServicesApi(env === undefined ? {} : { env });
  return api;
}

async function tab(device?: TestDevice, options: TabOptions = {}) {
  const opened = await openTab(api!, device ?? (await newDevice()), options);
  tabs.push(opened);
  return opened;
}

const KEY = new Uint8Array(32).fill(5);
const X25519 = Clipboard_KeyAlgorithm.X25519;

/** RequestJoin from `member` with a commitment to KEY, and the code unless `code` says otherwise. */
async function request(
  member: TestTab,
  clipboard: Clipboard,
  options: { code?: string | null; key?: Uint8Array } = {},
) {
  return member.calls().requestJoin({
    clipboardId: clipboard.id,
    streamId: member.id,
    keyCommitment: await keyCommitment(clipboard.id, options.key ?? KEY),
    keyAlgorithm: X25519,
    ...(options.code === null ? {} : { code: options.code ?? clipboard.code }),
  });
}

/** The member's own entry in its view. */
const ownEntry = (view: Clipboard) => view.members[view.members.length - 1]!;

/** Request, answer and reveal: ready for AcceptJoin. Returns the member ID. */
async function readyToAccept(
  owner: TestTab,
  member: TestTab,
  clipboard: Clipboard,
  options: { code?: string | null } = {},
) {
  const memberId = ownEntry(await request(member, clipboard, options)).id;
  await owner.calls().answerJoin({
    clipboardId: clipboard.id,
    streamId: owner.id,
    memberId,
    ownerNonce: generateOwnerNonce(),
  });
  await member.calls().revealJoin({
    clipboardId: clipboard.id,
    streamId: member.id,
    memberId,
    publicKey: KEY,
  });
  return memberId;
}

const ids = (clipboard: Clipboard, memberId: string, streamId: string) => ({
  clipboardId: clipboard.id,
  memberId,
  streamId,
});

describe('LookupClipboard', () => {
  test('finds a clipboard by its code as typed, with only what a stranger may see', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const stranger = await tab();
    const typed = formatCode(created.code).toLowerCase();
    const found = await stranger
      .calls()
      .lookupClipboard({ code: ` ${typed} `, streamId: stranger.id });
    expect(found).toMatchObject({
      id: created.id,
      code: created.code,
      viewer: Clipboard_Viewer.NONE,
      ownerState: MemberState.ACTIVE,
      state: Clipboard_State.OPEN,
    });
    expect(found.ownerPublicKey).toEqual(created.ownerPublicKey);
    expect(found.idleExpiresAt).toBeUndefined();
    expect(found.members).toEqual([]);
  });

  test('an unknown code is not_found, input that can’t be a code invalid_argument, a cooled-down one closed', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const stranger = await tab();
    const lookup = (code: string) =>
      stranger.calls().lookupClipboard({ code, streamId: stranger.id });
    const unknown = created.code === '000000' ? '111111' : '000000';
    expect((await refusal(lookup(unknown))).code).toBe(Code.NotFound);
    expect((await refusal(lookup('not a code'))).code).toBe(
      Code.InvalidArgument,
    );
    await owner
      .calls()
      .createClipboardCode({ id: created.id, streamId: owner.id });
    expect(await refusal(lookup(created.code))).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
  });

  test('needs an open stream of the caller, and counts per public IP once both check out', async () => {
    await start({ RATE_LIMIT_LOOKUPS_PER_IP: '2/1m' });
    const owner = await tab();
    const created = await createFrom(owner);
    const stranger = await tab();
    const lookup = (code: string, streamId = stranger.id) =>
      stranger.calls().lookupClipboard({ code, streamId });
    expect((await refusal(lookup(created.code, owner.id))).code).toBe(
      Code.NotFound,
    );
    expect((await refusal(lookup('?'))).code).toBe(Code.InvalidArgument);
    await lookup(created.code);
    await lookup(created.code);
    expect(await refusal(lookup(created.code))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: undefined,
    });
  });
});

describe('a code join', () => {
  test('commit, answer, reveal, approve: each tab sees its own view', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();

    const asked = await request(member, created);
    expect(asked.viewer).toBe(Clipboard_Viewer.MEMBER);
    const entry = ownEntry(asked);
    expect(entry).toMatchObject({
      status: Member_Status.PENDING,
      via: Member_Via.CODE,
      deviceId: member.device.id,
      state: MemberState.ACTIVE,
    });
    expect(entry.publicIp).toBeUndefined();
    const seenByOwner = await owner.clipboard((c) => c.members.length === 1);
    expect(seenByOwner.members[0]!.publicIp).toBe('203.0.113.7');
    expect(seenByOwner.members[0]!.keyCommitment).toEqual(entry.keyCommitment);

    const nonce = generateOwnerNonce();
    const answered = await owner
      .calls()
      .answerJoin({ ...ids(created, entry.id, owner.id), ownerNonce: nonce });
    expect(answered.members[0]!.ownerNonce).toEqual(nonce);
    expect(
      (await member.clipboard((c) => ownEntry(c)?.ownerNonce.length === 32))
        .viewer,
    ).toBe(Clipboard_Viewer.MEMBER);

    await member
      .calls()
      .revealJoin({ ...ids(created, entry.id, member.id), publicKey: KEY });
    const before = await api!.stores.clipboards.get(created.id);
    const joined = await owner
      .calls()
      .acceptJoin(ids(created, entry.id, owner.id));
    const row = joined.members[0]!;
    expect(row.status).toBe(Member_Status.JOINED);
    expect(row.publicKey).toEqual(KEY);
    expect(row.joinedAt).toBeDefined();
    // A device joining is activity.
    expect(timestampMs(joined.idleExpiresAt!)).toBeGreaterThanOrEqual(
      timestampMs(before!.record.idleExpiresAt!),
    );
    const memberView = await member.clipboard(
      (c) => ownEntry(c)?.status === Member_Status.JOINED,
    );
    expect(memberView.members).toHaveLength(1);
  });

  test('members never see each other', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const [a, b] = [await tab(), await tab()];
    await owner
      .calls()
      .acceptJoin(
        ids(created, await readyToAccept(owner, a, created), owner.id),
      );
    await owner
      .calls()
      .acceptJoin(
        ids(created, await readyToAccept(owner, b, created), owner.id),
      );
    const latest = await a.clipboard(
      (c) =>
        c.members.length > 0 && ownEntry(c).status === Member_Status.JOINED,
    );
    expect(latest.members.map((m) => m.deviceId)).toEqual([a.device.id]);
    expect(
      (await owner.clipboard((c) => c.members.length === 2)).members.map(
        (m) => m.status,
      ),
    ).toEqual([Member_Status.JOINED, Member_Status.JOINED]);
  });

  test('every step is refused out of turn or from the wrong side', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    const memberId = ownEntry(await request(member, created)).id;
    const at = (t: TestTab) => ids(created, memberId, t.id);

    // Before the answer: no reveal; before the reveal: no accept.
    expect(
      (
        await refusal(
          member.calls().revealJoin({ ...at(member), publicKey: KEY }),
        )
      ).code,
    ).toBe(Code.FailedPrecondition);
    expect((await refusal(owner.calls().acceptJoin(at(owner)))).code).toBe(
      Code.FailedPrecondition,
    );
    // Only the owner tab answers; once, though a repeat is a lost response.
    const nonce = generateOwnerNonce();
    expect(
      (
        await refusal(
          member.calls().answerJoin({ ...at(member), ownerNonce: nonce }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
    await owner.calls().answerJoin({ ...at(owner), ownerNonce: nonce });
    await owner.calls().answerJoin({ ...at(owner), ownerNonce: nonce });
    expect(
      (
        await refusal(
          owner
            .calls()
            .answerJoin({ ...at(owner), ownerNonce: generateOwnerNonce() }),
        )
      ).code,
    ).toBe(Code.FailedPrecondition);
    expect(
      (
        await refusal(
          owner
            .calls()
            .answerJoin({ ...at(owner), ownerNonce: new Uint8Array(8) }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    // Only the tab holding it reveals, and only the key it committed to.
    const sameBrowser = await tab(member.device);
    expect(
      (
        await refusal(
          sameBrowser
            .calls()
            .revealJoin({ ...at(sameBrowser), publicKey: KEY }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
    expect(
      (
        await refusal(
          member.calls().revealJoin({
            ...at(member),
            publicKey: new Uint8Array(32).fill(6),
          }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
    await member.calls().revealJoin({ ...at(member), publicKey: KEY });
    await member.calls().revealJoin({ ...at(member), publicKey: KEY });
    // A code join is approved by the owner tab, not the member.
    expect((await refusal(member.calls().acceptJoin(at(member)))).code).toBe(
      Code.PermissionDenied,
    );
    expect(
      (await refusal(owner.calls().acceptJoin(ids(created, newId(), owner.id))))
        .code,
    ).toBe(Code.NotFound);
    await owner.calls().acceptJoin(at(owner));
    expect((await refusal(owner.calls().acceptJoin(at(owner)))).code).toBe(
      Code.FailedPrecondition,
    );
  });
});

describe('RequestJoin refusals', () => {
  test('an old code is closed; the owner device may not join its own clipboard', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    expect(
      await refusal(request(member, created, { code: null })),
    ).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
    await owner
      .calls()
      .createClipboardCode({ id: created.id, streamId: owner.id });
    expect((await refusal(request(member, created))).reason).toBe(
      ClipboardError_Reason.CLOSED,
    );
    const ownerOtherTab = await tab(owner.device);
    const renewed = await api!.stores.clipboards.get(created.id);
    expect(
      (
        await refusal(
          request(ownerOtherTab, { ...created, code: renewed!.record.code }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
  });

  test('nobody joins while the owner is inactive', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    await owner.close();
    const member = await tab();
    expect(await refusal(request(member, created))).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.OWNER_INACTIVE,
    });
  });

  test('a full clipboard, too many waiting, and the joining tab’s clipboard limit', async () => {
    await start({
      LIMIT_ANONYMOUS_CLIPBOARD_MAX_DEVICES: '1',
      CLIPBOARD_MAX_PENDING: '2',
    });
    const owner = await tab();
    const created = await createFrom(owner);
    const first = await tab();
    await owner
      .calls()
      .acceptJoin(
        ids(created, await readyToAccept(owner, first, created), owner.id),
      );
    expect(await refusal(request(await tab(), created))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.FULL,
    });

    const roomy = await tab();
    const other = await createFrom(roomy);
    // An anonymous tab already in a clipboard (it owns one).
    const busy = await tab();
    await createFrom(busy);
    expect(await refusal(request(busy, other))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.CLIPBOARD_LIMIT,
    });
    await request(await tab(), other);
    await request(await tab(), other);
    expect(await refusal(request(await tab(), other))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.TOO_MANY_REQUESTS,
    });
  });

  test('a repeat from the holding tab returns the entry; another tab of the device is told to use that one', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    const first = ownEntry(await request(member, created));
    expect(ownEntry(await request(member, created)).id).toBe(first.id);
    expect(
      (
        await refusal(
          request(member, created, { key: new Uint8Array(32).fill(7) }),
        )
      ).code,
    ).toBe(Code.FailedPrecondition);
    const sameBrowser = await tab(member.device);
    expect(await refusal(request(sameBrowser, created))).toMatchObject({
      code: Code.AlreadyExists,
      reason: ClipboardError_Reason.JOINED_ON_ANOTHER_TAB,
    });
  });

  test('an entry whose tab died without leaving ends, and the new request goes on', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    const first = ownEntry(await request(member, created));
    await member.close();
    const again = await tab(member.device);
    const second = ownEntry(await request(again, created));
    expect(second.id).not.toBe(first.id);
    const stored = await api!.stores.clipboards.get(created.id);
    expect(stored?.members.find((m) => m.id === first.id)?.status).toBe(
      Member_Status.CANCELLED,
    );
  });

  test('join requests count per public IP once their stream checks out, refused or not', async () => {
    await start({ RATE_LIMIT_JOINS_PER_IP: '1/1h' });
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab(undefined, { ip: '198.51.100.9' });
    await refusal(request(member, created, { code: null }));
    expect(await refusal(request(member, created))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: undefined,
    });
  });

  test('a signed-in device of the owner’s account joins without the code, as ACCOUNT, with its signature', async () => {
    await start();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const laptop = await tab(undefined, { user: 'u1' });
    const memberId = ownEntry(
      await request(laptop, created, { code: null }),
    ).id;
    await owner.calls().answerJoin({
      ...ids(created, memberId, owner.id),
      ownerNonce: generateOwnerNonce(),
    });
    const signature = new Uint8Array(64).fill(2);
    await laptop.calls().revealJoin({
      ...ids(created, memberId, laptop.id),
      publicKey: KEY,
      keySignature: signature,
    });
    const row = (
      await owner.clipboard((c) => c.members[0]?.publicKey.length === 32)
    ).members[0]!;
    expect(row.via).toBe(Member_Via.ACCOUNT);
    expect(row.keySignature).toEqual(signature);
  });
});

describe('DeclineJoin, RemoveMember', () => {
  test('the outcome depends on who declines and how the entry started', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const [a, b] = [await tab(), await tab()];
    const rejected = ownEntry(await request(a, created)).id;
    const gaveUp = ownEntry(await request(b, created)).id;
    const byOwner = await owner
      .calls()
      .declineJoin(ids(created, rejected, owner.id));
    expect(byOwner.members.find((m) => m.id === rejected)?.status).toBe(
      Member_Status.REJECTED,
    );
    const bySide = await b.calls().declineJoin(ids(created, gaveUp, b.id));
    expect(ownEntry(bySide).status).toBe(Member_Status.CANCELLED);
    expect(ownEntry(bySide).endedAt).toBeDefined();
    // Ended: no second decline, and the tab is free to ask again at once.
    expect(
      (await refusal(b.calls().declineJoin(ids(created, gaveUp, b.id)))).code,
    ).toBe(Code.FailedPrecondition);
    const again = await request(b, created);
    expect(again.members.map((m) => m.status)).toEqual([
      Member_Status.CANCELLED,
      Member_Status.PENDING,
    ]);
    expect(
      (
        await refusal(
          (await tab()).calls().declineJoin(ids(created, gaveUp, owner.id)),
        )
      ).code,
    ).toBe(Code.NotFound);
  });

  test('the owner removes a joined member; the last member leaving a gone owner closes it', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    const memberId = await readyToAccept(owner, member, created);
    expect(
      (
        await refusal(
          owner.calls().removeMember(ids(created, memberId, owner.id)),
        )
      ).code,
    ).toBe(Code.FailedPrecondition);
    await owner.calls().acceptJoin(ids(created, memberId, owner.id));
    expect(
      (
        await refusal(
          member.calls().removeMember(ids(created, memberId, member.id)),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
    const removed = await owner
      .calls()
      .removeMember(ids(created, memberId, owner.id));
    expect(removed.members[0]!.status).toBe(Member_Status.REMOVED);
    expect(
      (
        await member.clipboard(
          (c) => ownEntry(c)?.status === Member_Status.REMOVED,
        )
      ).viewer,
    ).toBe(Clipboard_Viewer.MEMBER);
    // Removed: the member's anonymous place is free again.
    expect((await createFrom(member)).state).toBe(Clipboard_State.OPEN);
  });
});

describe('InviteDevice', () => {
  test('invites a device on this network; every tab of it sees the invite, even one opened later', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const kiwi = await newDevice();
    const kiwiTab = await tab(kiwi);
    const invited = await owner.calls().inviteDevice({
      clipboardId: created.id,
      streamId: owner.id,
      deviceId: kiwi.id,
    });
    const row = invited.members[0]!;
    expect(row).toMatchObject({
      status: Member_Status.INVITED,
      via: Member_Via.INVITE,
      deviceId: kiwi.id,
      state: MemberState.UNKNOWN,
    });
    expect((await kiwiTab.clipboard((c) => c.id === created.id)).viewer).toBe(
      Clipboard_Viewer.MEMBER,
    );
    const later = await tab(kiwi);
    expect(
      (await later.clipboard((c) => c.id === created.id)).members[0]!.status,
    ).toBe(Member_Status.INVITED);
    expect(await api!.stores.invites.due(Date.now(), 10)).toEqual([
      { clipboardId: created.id, memberId: row.id, deviceId: kiwi.id },
    ]);
    // Inviting again changes nothing.
    const again = await owner.calls().inviteDevice({
      clipboardId: created.id,
      streamId: owner.id,
      deviceId: kiwi.id,
    });
    expect(again.members).toHaveLength(1);
  });

  test('the first tab to commit holds it, the others see it in another tab, and it accepts', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const kiwi = await newDevice();
    const [first, second] = [await tab(kiwi), await tab(kiwi)];
    await owner.calls().inviteDevice({
      clipboardId: created.id,
      streamId: owner.id,
      deviceId: kiwi.id,
    });
    const memberId = await readyToAccept(owner, first, created, { code: null });
    expect(await api!.stores.invites.due(Date.now(), 10)).toEqual([]);
    expect(
      (await second.clipboard((c) => c.viewer === Clipboard_Viewer.OTHER_TAB))
        .members,
    ).toEqual([]);
    // The owner tab doesn't accept an invite; the invited tab does.
    expect(
      (
        await refusal(
          owner.calls().acceptJoin(ids(created, memberId, owner.id)),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
    const accepted = await first
      .calls()
      .acceptJoin(ids(created, memberId, first.id));
    expect(ownEntry(accepted).status).toBe(Member_Status.JOINED);
  });

  test('the tab that takes an invite sets the entry’s login, not the tab the device had when invited', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const kiwi = await newDevice();
    const signedIn = await tab(kiwi, { user: 'u2' });
    const invited = await owner.calls().inviteDevice({
      clipboardId: created.id,
      streamId: owner.id,
      deviceId: kiwi.id,
    });
    expect(
      (await api!.stores.clipboards.get(created.id))?.members[0]?.userId,
    ).toBe('u2');
    await signedIn.close();
    const anonymous = await tab(kiwi);
    await request(anonymous, created, { code: null });
    const stored = await api!.stores.clipboards.get(created.id);
    expect(stored?.members[0]).toMatchObject({
      id: invited.members[0]!.id,
      status: Member_Status.PENDING,
      streamId: anonymous.id,
    });
    expect(stored?.members[0]?.userId).toBeUndefined();
  });

  test('an invite counts toward the invited tab’s clipboard limit only when it accepts', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const kiwi = await newDevice();
    const kiwiTab = await tab(kiwi);
    await createFrom(kiwiTab);
    await owner.calls().inviteDevice({
      clipboardId: created.id,
      streamId: owner.id,
      deviceId: kiwi.id,
    });
    const memberId = await readyToAccept(owner, kiwiTab, created, {
      code: null,
    });
    expect(
      await refusal(
        kiwiTab.calls().acceptJoin(ids(created, memberId, kiwiTab.id)),
      ),
    ).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.CLIPBOARD_LIMIT,
    });
  });

  test('declining: the invited device declines, the owner withdraws', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const [kiwi, lychee] = [await newDevice(), await newDevice()];
    const [kiwiTab] = [await tab(kiwi), await tab(lychee)];
    const invite = async (deviceId: string) =>
      (
        await owner.calls().inviteDevice({
          clipboardId: created.id,
          streamId: owner.id,
          deviceId,
        })
      ).members.find((m) => m.deviceId === deviceId)!.id;
    const kiwiInvite = await invite(kiwi.id);
    const lycheeInvite = await invite(lychee.id);
    const declined = await kiwiTab
      .calls()
      .declineJoin(ids(created, kiwiInvite, kiwiTab.id));
    expect(ownEntry(declined).status).toBe(Member_Status.DECLINED);
    const withdrawn = await owner
      .calls()
      .declineJoin(ids(created, lycheeInvite, owner.id));
    expect(withdrawn.members.find((m) => m.id === lycheeInvite)?.status).toBe(
      Member_Status.CANCELLED,
    );
    expect(await api!.stores.invites.due(Date.now(), 10)).toEqual([]);
  });

  test('refused: not the owner tab, not on the network, the owner device; counted for the owner’s IP', async () => {
    await start({ RATE_LIMIT_JOINS_PER_IP: '3/1h' });
    const owner = await tab();
    const created = await createFrom(owner);
    const elsewhere = await newDevice();
    await tab(elsewhere, { ip: '198.51.100.9' });
    const sameBrowser = await tab(owner.device);
    const invite = (deviceId: string, from = owner) =>
      from
        .calls()
        .inviteDevice({ clipboardId: created.id, streamId: from.id, deviceId });
    expect((await refusal(invite(elsewhere.id, sameBrowser))).code).toBe(
      Code.PermissionDenied,
    );
    expect(await refusal(invite(elsewhere.id))).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.NOT_ON_NETWORK,
    });
    expect((await refusal(invite(owner.device.id))).code).toBe(
      Code.InvalidArgument,
    );
    expect((await refusal(invite(''))).code).toBe(Code.InvalidArgument);
    expect((await refusal(invite('Not-A-Device'))).code).toBe(
      Code.InvalidArgument,
    );
    // Two counted (malformed IDs are refused before): one more, then no more.
    await refusal(invite(elsewhere.id));
    expect(await refusal(invite(elsewhere.id))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: undefined,
    });
  });
});
