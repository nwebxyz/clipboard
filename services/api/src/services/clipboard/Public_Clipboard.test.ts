import { timestampMs } from '@bufbuild/protobuf/wkt';
import {
  AccessError_Reason,
  Clipboard_CloseReason,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  Member_Status,
  MemberState,
} from '@clipboard/proto-gen';
import { Code } from '@connectrpc/connect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { topics } from '../../stores/events';
import { newDevice, type TestDevice } from '../../testing/callers';
import {
  createFrom,
  OWNER_KEY,
  openTab,
  refusal,
  type TabOptions,
  type TestTab,
} from '../../testing/clipboardCalls';
import { memberRecord } from '../../testing/clipboardFixtures';
import { startServicesApi, type ServicesApi } from '../../testing/harness';
import { newId } from './rules';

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

const MINUTE = 60_000;
const IP = '203.0.113.7';

/** The devices "On this network" lists in the tab's last presence event. */
const nearbyOf = (t: TestTab) =>
  t.events
    .flatMap((e) => (e.event.case === 'presence' ? [e.event.value] : []))
    .at(-1)
    ?.nearby.map((d) => d.id);

describe('CreateClipboard', () => {
  test('starts a clipboard owned by the tab, and sends it on the stream', async () => {
    await start({ LIMIT_ANONYMOUS_CLIPBOARD_MAX_DEVICES: '3' });
    const owner = await tab();
    const before = Date.now();
    const created = await createFrom(owner);
    expect(created.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(created.viewer).toBe(Clipboard_Viewer.OWNER);
    expect(created.state).toBe(Clipboard_State.OPEN);
    expect(created.ownerState).toBe(MemberState.ACTIVE);
    expect(created.ownerPublicKey).toEqual(OWNER_KEY);
    expect(created.onAccount).toBe(false);
    expect(created.maxDevices).toBe(3);
    expect(created.owner?.deviceId).toBe(owner.device.id);
    expect(created.owner?.info?.name).toBe('Mango');
    const idle = timestampMs(created.idleExpiresAt!);
    const max = timestampMs(created.maxExpiresAt!);
    expect(idle).toBeGreaterThanOrEqual(before + 10 * MINUTE);
    expect(max - timestampMs(created.createdAt!)).toBe(24 * 60 * MINUTE);
    expect(await owner.clipboard((c) => c.id === created.id)).toEqual(created);
    const code = await api!.stores.codes.get(created.code);
    expect(code?.clipboardId).toBe(created.id);
  });

  test('signed in, it is on the account with the tier’s limits and the signature', async () => {
    await start({ LIMIT_FREE_CLIPBOARD_MAX_DEVICES: '10' });
    const owner = await tab(undefined, { user: 'u1' });
    const signature = new Uint8Array(64).fill(3);
    const created = await owner.calls().createClipboard({
      streamId: owner.id,
      ownerPublicKey: OWNER_KEY,
      ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      ownerKeySignature: signature,
    });
    expect(created.onAccount).toBe(true);
    expect(created.maxDevices).toBe(10);
    expect(created.ownerKeySignature).toEqual(signature);
    expect(await api!.stores.indexes.account('u1')).toEqual([created.id]);
  });

  test('needs an open stream of the caller’s own device and login', async () => {
    await start();
    const device = await newDevice();
    const signedIn = await tab(device, { user: 'u1' });
    const other = await tab();
    const create = (streamId: string, from: TestTab) =>
      from.calls().createClipboard({
        streamId,
        ownerPublicKey: OWNER_KEY,
        ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      });
    const anonymous = await tab(device);
    // Another device's stream, the same device signed out, a made-up one.
    expect((await refusal(create(other.id, signedIn))).code).toBe(
      Code.NotFound,
    );
    expect((await refusal(create(signedIn.id, anonymous))).code).toBe(
      Code.NotFound,
    );
    expect((await refusal(create('a'.repeat(26), anonymous))).code).toBe(
      Code.NotFound,
    );
    expect((await refusal(create('not a stream', anonymous))).code).toBe(
      Code.NotFound,
    );
    await anonymous.close();
    expect((await refusal(create(anonymous.id, signedIn))).code).toBe(
      Code.NotFound,
    );
  });

  test('refuses a malformed owner key or an oversized signature', async () => {
    await start();
    const owner = await tab();
    const create = (init: object) =>
      owner.calls().createClipboard({
        streamId: owner.id,
        ownerPublicKey: OWNER_KEY,
        ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        ...init,
      });
    for (const init of [
      { ownerPublicKey: new Uint8Array(31) },
      { ownerKeyAlgorithm: Clipboard_KeyAlgorithm.UNKNOWN },
      { ownerKeySignature: new Uint8Array(129) },
    ]) {
      expect((await refusal(create(init))).code).toBe(Code.InvalidArgument);
    }
  });

  test('with ANONYMOUS_CREATE_DISABLED, only signed-in callers start one', async () => {
    await start({ ANONYMOUS_CREATE_DISABLED: 'true' });
    const anonymous = await tab();
    expect(await refusal(createFrom(anonymous))).toMatchObject({
      code: Code.PermissionDenied,
      access: AccessError_Reason.LOGIN_REQUIRED,
    });
    const signedIn = await tab(undefined, { user: 'u1' });
    expect((await createFrom(signedIn)).state).toBe(Clipboard_State.OPEN);
  });

  test('an anonymous tab holds one clipboard; closing it frees the place', async () => {
    await start();
    const owner = await tab();
    const first = await createFrom(owner);
    expect(await refusal(createFrom(owner))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.CLIPBOARD_LIMIT,
    });
    // Another tab of the same browser has a place of its own.
    const second = await tab(owner.device);
    expect((await createFrom(second)).state).toBe(Clipboard_State.OPEN);
    await owner.calls().closeClipboard({ id: first.id, streamId: owner.id });
    expect((await createFrom(owner)).state).toBe(Clipboard_State.OPEN);
  });

  test('a place held by a clipboard that closed without freeing it is taken back', async () => {
    await start();
    const owner = await tab();
    const first = await createFrom(owner);
    // Closed behind the API's back: the slot is still listed.
    await api!.stores.clipboards.update(first.id, (c) => {
      c.record.state = Clipboard_State.CLOSED;
    });
    expect((await createFrom(owner)).state).toBe(Clipboard_State.OPEN);
  });

  test('signed in, LIMIT_<TIER>_MAX_CLIPBOARDS counts the account’s clipboards across devices', async () => {
    await start({ LIMIT_FREE_MAX_CLIPBOARDS: '2' });
    const a = await tab(undefined, { user: 'u1' });
    const b = await tab(undefined, { user: 'u1' });
    await createFrom(a);
    const second = await createFrom(b);
    expect(await refusal(createFrom(a))).toMatchObject({
      code: Code.ResourceExhausted,
      reason: ClipboardError_Reason.CLIPBOARD_LIMIT,
    });
    await b.calls().closeClipboard({ id: second.id, streamId: b.id });
    expect((await createFrom(a)).state).toBe(Clipboard_State.OPEN);
  });

  test('codes are limited per public IP anonymous and per user signed in, after the clipboard limit', async () => {
    await start({
      RATE_LIMIT_CODES_PER_IP: '2/1h',
      RATE_LIMIT_CODES_PER_USER: '1/1h',
    });
    const owner = await tab();
    const first = await createFrom(owner);
    // Refused at the clipboard limit: no code used.
    await refusal(createFrom(owner));
    await owner.calls().closeClipboard({ id: first.id, streamId: owner.id });
    const second = await createFrom(owner);
    await owner.calls().closeClipboard({ id: second.id, streamId: owner.id });
    expect(await refusal(createFrom(owner))).toEqual({
      code: Code.ResourceExhausted,
      reason: undefined,
      access: undefined,
    });
    // A signed-in user is counted on its own: one code, then no more.
    const user = await tab(undefined, { user: 'u1' });
    await createFrom(user);
    expect((await refusal(createFrom(user))).code).toBe(Code.ResourceExhausted);
    expect(await api!.stores.indexes.account('u1')).toHaveLength(1);
  });
});

describe('ExtendClipboard, CreateClipboardCode', () => {
  test('extend moves the idle close time, never past the maximum lifetime', async () => {
    await start({ CLIPBOARD_IDLE_TTL: '10m', CLIPBOARD_MAX_LIFETIME: '10m' });
    const owner = await tab();
    const created = await createFrom(owner);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const extended = await owner
      .calls()
      .extendClipboard({ id: created.id, streamId: owner.id });
    // At the cap: it succeeds and changes nothing.
    expect(extended.idleExpiresAt).toEqual(created.maxExpiresAt);
  });

  test('extend moves the idle close time forward', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const extended = await owner
      .calls()
      .extendClipboard({ id: created.id, streamId: owner.id });
    expect(timestampMs(extended.idleExpiresAt!)).toBeGreaterThan(
      timestampMs(created.idleExpiresAt!),
    );
    const due = await api!.stores.clipboards.due(
      timestampMs(created.idleExpiresAt!),
      100,
    );
    expect(due).not.toContain(created.id);
  });

  test('a new code replaces the old one, which cools down at once', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const renewed = await owner
      .calls()
      .createClipboardCode({ id: created.id, streamId: owner.id });
    expect(renewed.code).not.toBe(created.code);
    const old = await api!.stores.codes.get(created.code);
    expect(old?.clipboardId).toBeUndefined();
    expect(old?.expiresAt).toBeDefined();
    expect((await api!.stores.codes.get(renewed.code))?.clipboardId).toBe(
      created.id,
    );
    expect(await owner.clipboard((c) => c.code === renewed.code)).toBeDefined();
  });

  test('only the owner tab may extend or renew the code, and only while open', async () => {
    await start({ RATE_LIMIT_CODES_PER_IP: '2/1h' });
    const owner = await tab();
    const sameBrowser = await tab(owner.device);
    const created = await createFrom(owner);
    const args = { id: created.id, streamId: sameBrowser.id };
    expect(
      (await refusal(sameBrowser.calls().extendClipboard(args))).code,
    ).toBe(Code.PermissionDenied);
    expect(
      (await refusal(sameBrowser.calls().createClipboardCode(args))).code,
    ).toBe(Code.PermissionDenied);
    expect(
      (
        await refusal(
          owner.calls().extendClipboard({ id: newId(), streamId: owner.id }),
        )
      ).code,
    ).toBe(Code.NotFound);
    await owner.calls().closeClipboard({ id: created.id, streamId: owner.id });
    const own = { id: created.id, streamId: owner.id };
    for (const call of [
      owner.calls().extendClipboard(own),
      owner.calls().createClipboardCode(own),
    ]) {
      expect(await refusal(call)).toMatchObject({
        code: Code.FailedPrecondition,
        reason: ClipboardError_Reason.CLOSED,
      });
    }
    // The refused new codes used none of the two allowed: one is left after Create.
    const again = await createFrom(owner);
    expect(again.state).toBe(Clipboard_State.OPEN);
  });
});

describe('CloseClipboard', () => {
  test('the owner tab closes it once; its code cools down and the stream gets it closed', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const closed = await owner
      .calls()
      .closeClipboard({ id: created.id, streamId: owner.id });
    expect(closed.state).toBe(Clipboard_State.CLOSED);
    expect(closed.closeReason).toBe(Clipboard_CloseReason.BY_OWNER);
    expect(closed.viewer).toBe(Clipboard_Viewer.OWNER);
    expect(
      (await api!.stores.codes.get(created.code))?.clipboardId,
    ).toBeUndefined();
    expect(
      await owner.clipboard(
        (c) => c.id === created.id && c.state === Clipboard_State.CLOSED,
      ),
    ).toMatchObject({ closeReason: Clipboard_CloseReason.BY_OWNER });
    expect(
      await refusal(
        owner.calls().closeClipboard({ id: created.id, streamId: owner.id }),
      ),
    ).toMatchObject({
      code: Code.FailedPrecondition,
      reason: ClipboardError_Reason.CLOSED,
    });
  });

  test('another device on the owner’s account closes an account clipboard', async () => {
    await start();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const otherDevice = await tab(undefined, { user: 'u1' });
    const closed = await otherDevice
      .calls()
      .closeClipboard({ id: created.id, streamId: otherDevice.id });
    expect(closed.closeReason).toBe(Clipboard_CloseReason.FROM_ACCOUNT);
    expect(closed.viewer).toBe(Clipboard_Viewer.NONE);
    expect(
      await owner.clipboard((c) => c.state === Clipboard_State.CLOSED),
    ).toMatchObject({ closeReason: Clipboard_CloseReason.FROM_ACCOUNT });
    expect(await api!.stores.indexes.account('u1')).toEqual([]);
  });

  test('anyone else is refused: another user, or a clipboard not on the account', async () => {
    await start();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const stranger = await tab(undefined, { user: 'u2' });
    expect(
      (
        await refusal(
          stranger
            .calls()
            .closeClipboard({ id: created.id, streamId: stranger.id }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
    const anonymousOwner = await tab();
    const local = await createFrom(anonymousOwner);
    const sameBrowser = await tab(anonymousOwner.device);
    expect(
      (
        await refusal(
          sameBrowser
            .calls()
            .closeClipboard({ id: local.id, streamId: sameBrowser.id }),
        )
      ).code,
    ).toBe(Code.PermissionDenied);
  });
});

describe('LeaveClipboards', () => {
  /** Adds a member entry held by `holder`, as joining would. */
  async function addMember(
    clipboardId: string,
    holder: TestTab,
    status: Member_Status,
  ) {
    const id = newId();
    await api!.stores.clipboards.update(clipboardId, (c, now) => {
      const m = memberRecord({
        id,
        clipboardId,
        now,
        deviceId: holder.device.id,
        status,
      });
      m.streamId = holder.id;
      c.members.push(m);
    });
    return id;
  }

  test('an owner alone closes it (OWNER_LEFT), even with its stream gone', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    await owner.close();
    await owner
      .calls()
      .leaveClipboards({ streamId: owner.id, clipboardIds: [created.id] });
    const stored = await api!.stores.clipboards.get(created.id);
    expect(stored?.record.state).toBe(Clipboard_State.CLOSED);
    expect(stored?.record.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
  });

  test('with members, the owner is gone and waiting entries end; the last member leaving closes it', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    const waiting = await tab();
    const joinedId = await addMember(created.id, member, Member_Status.JOINED);
    const pendingId = await addMember(
      created.id,
      waiting,
      Member_Status.PENDING,
    );

    await owner
      .calls()
      .leaveClipboards({ streamId: owner.id, clipboardIds: [created.id] });
    let stored = await api!.stores.clipboards.get(created.id);
    expect(stored?.record.state).toBe(Clipboard_State.OPEN);
    expect(stored?.record.ownerLeftAt).toBeDefined();
    const status = (id: string) =>
      stored?.members.find((m) => m.id === id)?.status;
    expect(status(joinedId)).toBe(Member_Status.JOINED);
    expect(status(pendingId)).toBe(Member_Status.CANCELLED);
    const seen = await member.clipboard(
      (c) => c.ownerState === MemberState.GONE,
    );
    expect(seen.viewer).toBe(Clipboard_Viewer.MEMBER);
    expect(seen.members.map((m) => m.id)).toEqual([joinedId]);

    await member
      .calls()
      .leaveClipboards({ streamId: member.id, clipboardIds: [created.id] });
    stored = await api!.stores.clipboards.get(created.id);
    expect(status(joinedId)).toBe(Member_Status.LEFT);
    expect(stored?.record.state).toBe(Clipboard_State.CLOSED);
    expect(stored?.record.closeReason).toBe(Clipboard_CloseReason.OWNER_LEFT);
  });

  test('a member leaving frees its place under the anonymous limit', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const member = await tab();
    await addMember(created.id, member, Member_Status.JOINED);
    await api!.stores.presence.update(member.id, (r) => {
      r.clipboardIds.push(created.id);
    });
    await member
      .calls()
      .leaveClipboards({ streamId: member.id, clipboardIds: [created.id] });
    expect((await api!.stores.presence.get(member.id))?.clipboardIds).toEqual(
      [],
    );
    expect((await createFrom(member)).state).toBe(Clipboard_State.OPEN);
  });

  // The connection stays open in these: a host may never tell the API that a
  // tab closed its own.
  test('a closing tab in no clipboard goes offline at once, its stream still open', async () => {
    await start();
    const watcher = await tab(undefined, { ip: IP });
    const closing = await tab(undefined, { ip: IP });
    await vi.waitFor(
      () => expect(nearbyOf(watcher)).toEqual([closing.device.id]),
      3000,
    );
    await closing
      .calls()
      .leaveClipboards({ streamId: closing.id, tabClosing: true });
    expect(await api!.stores.presence.get(closing.id)).toBeUndefined();
    await vi.waitFor(() => expect(nearbyOf(watcher)).toEqual([]), 3000);
    expect(closing.ended()).toBe(false);
  });

  test('a closing tab tells the account’s other devices', async () => {
    await start();
    const closing = await tab(undefined, { user: 'u1', ip: IP });
    const published = vi.spyOn(api!.stores.events, 'publish');
    await closing
      .calls()
      .leaveClipboards({ streamId: closing.id, tabClosing: true });
    expect(published.mock.calls.map(([topic]) => topic).sort()).toEqual(
      [topics.ip(IP), topics.user('u1')].sort(),
    );
  });

  test('leaving a clipboard keeps the tab online', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    await owner
      .calls()
      .leaveClipboards({ streamId: owner.id, clipboardIds: [created.id] });
    expect(await api!.stores.presence.get(owner.id)).toBeDefined();
  });

  test('another device can’t take a tab offline', async () => {
    await start();
    const victim = await tab();
    const stranger = await tab();
    await stranger
      .calls()
      .leaveClipboards({ streamId: victim.id, tabClosing: true });
    expect(await api!.stores.presence.get(victim.id)).toBeDefined();
  });

  test('unknown and malformed IDs are passed over', async () => {
    await start();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    await owner.calls().leaveClipboards({
      streamId: owner.id,
      clipboardIds: [newId(), 'junk', created.id],
    });
    expect((await api!.stores.clipboards.get(created.id))?.record.state).toBe(
      Clipboard_State.CLOSED,
    );
    // A stream ID that can't be one changes nothing.
    await owner
      .calls()
      .leaveClipboards({ streamId: 'junk', clipboardIds: [created.id] });
  });

  test('only the device that holds an entry ends it, and the list is bounded', async () => {
    await start();
    const owner = await tab();
    const created = await createFrom(owner);
    const stranger = await tab();
    // Names the owner's stream, from another device: nothing happens.
    await stranger
      .calls()
      .leaveClipboards({ streamId: owner.id, clipboardIds: [created.id] });
    expect((await api!.stores.clipboards.get(created.id))?.record.state).toBe(
      Clipboard_State.OPEN,
    );
    expect(
      (
        await refusal(
          stranger.calls().leaveClipboards({
            streamId: stranger.id,
            clipboardIds: [newId(), newId()],
          }),
        )
      ).code,
    ).toBe(Code.InvalidArgument);
  });
});
