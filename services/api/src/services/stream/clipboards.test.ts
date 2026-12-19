import {
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  Member_Status,
  MemberState,
} from '@clipboard/proto-gen';
import { afterEach, describe, expect, test } from 'vitest';
import { newDevice, type TestDevice } from '../../testing/callers';
import {
  createFrom,
  openTab,
  refusal,
  type TabOptions,
  type TestTab,
} from '../../testing/clipboardCalls';
import { memberRecord } from '../../testing/clipboardFixtures';
import { startServicesApi, type ServicesApi } from '../../testing/harness';
import { newId } from '../clipboard/rules';

/*
 * Clipboards on the stream (docs/clipboards.md, "One stream per tab"): which
 * ones a tab sees, the takeover on a reconnect, and how changes arrive.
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

async function tab(device?: TestDevice, options: TabOptions = {}) {
  const opened = await openTab(api!, device ?? (await newDevice()), options);
  tabs.push(opened);
  return opened;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('reconnecting', () => {
  test('naming the previous stream takes its clipboards over, at once', async () => {
    api = await startServicesApi();
    const before = await tab();
    const created = await createFrom(before);
    const after = await tab(before.device, {
      request: { previousStreamId: before.id, clipboardIds: [created.id] },
    });
    const seen = await after.clipboard((c) => c.id === created.id);
    expect(seen.viewer).toBe(Clipboard_Viewer.OWNER);
    expect(seen.ownerState).toBe(MemberState.ACTIVE);
    expect(
      (await api.stores.clipboards.get(created.id))?.record.ownerStreamId,
    ).toBe(after.id);
    // It counts toward the new stream's anonymous limit, and the new tab
    // acts as owner.
    expect((await refusal(createFrom(after))).reason).toBe(
      ClipboardError_Reason.CLIPBOARD_LIMIT,
    );
    await after.calls().extendClipboard({ id: created.id, streamId: after.id });
  });

  test('member entries the previous stream held move too', async () => {
    api = await startServicesApi();
    const owner = await tab();
    const created = await createFrom(owner);
    const before = await tab();
    const memberId = newId();
    await api.stores.clipboards.update(created.id, (c, now) => {
      const m = memberRecord({
        id: memberId,
        clipboardId: created.id,
        now,
        deviceId: before.device.id,
        status: Member_Status.JOINED,
      });
      m.streamId = before.id;
      c.members.push(m);
    });
    const after = await tab(before.device, {
      request: { previousStreamId: before.id, clipboardIds: [created.id] },
    });
    const seen = await after.clipboard((c) => c.id === created.id);
    expect(seen.viewer).toBe(Clipboard_Viewer.MEMBER);
    expect(seen.members.map((m) => [m.id, m.state])).toEqual([
      [memberId, MemberState.ACTIVE],
    ]);
  });

  test('another tab can’t take a clipboard over, even of the same browser', async () => {
    api = await startServicesApi();
    const owner = await tab();
    const created = await createFrom(owner);
    const other = await tab(owner.device, {
      request: { previousStreamId: newId(), clipboardIds: [created.id] },
    });
    await sleep(100);
    expect(other.clipboards()).toEqual([]);
    expect(
      (await api.stores.clipboards.get(created.id))?.record.ownerStreamId,
    ).toBe(owner.id);
  });

  test('a listed clipboard that closed comes back closed; one the API forgot, as a stub', async () => {
    api = await startServicesApi();
    // Signed in: the list may hold more than one.
    const before = await tab(undefined, { user: 'u1' });
    const created = await createFrom(before);
    await before
      .calls()
      .closeClipboard({ id: created.id, streamId: before.id });
    const forgotten = newId();
    const after = await tab(before.device, {
      user: 'u1',
      request: {
        previousStreamId: before.id,
        clipboardIds: [created.id, forgotten],
      },
    });
    expect(await after.clipboard((c) => c.id === created.id)).toMatchObject({
      state: Clipboard_State.CLOSED,
      closeReason: Clipboard_CloseReason.BY_OWNER,
      viewer: Clipboard_Viewer.OWNER,
    });
    expect(await after.clipboard((c) => c.id === forgotten)).toMatchObject({
      state: Clipboard_State.CLOSED,
      closeReason: Clipboard_CloseReason.UNKNOWN,
      code: '',
    });
  });
});

describe('account clipboards', () => {
  test('every signed-in tab of the account sees them, at open and as they start', async () => {
    api = await startServicesApi();
    const owner = await tab(undefined, { user: 'u1' });
    const first = await createFrom(owner);
    const otherDevice = await tab(undefined, { user: 'u1' });
    const atOpen = await otherDevice.clipboard((c) => c.id === first.id);
    expect(atOpen.viewer).toBe(Clipboard_Viewer.NONE);
    expect(atOpen.members).toEqual([]);
    expect(atOpen.idleExpiresAt).toBeDefined();
    const sameBrowser = await otherDevice.clipboard((c) => c.id === first.id);
    expect(sameBrowser.ownerPublicKey).toEqual(first.ownerPublicKey);

    const ownerTab2 = await tab(owner.device, { user: 'u1' });
    expect((await ownerTab2.clipboard((c) => c.id === first.id)).viewer).toBe(
      Clipboard_Viewer.OTHER_TAB,
    );

    const second = await createFrom(owner);
    expect(
      (await otherDevice.clipboard((c) => c.id === second.id)).viewer,
    ).toBe(Clipboard_Viewer.NONE);
  });

  test('another user, the same device signed out, and a clipboard started signed out see nothing', async () => {
    api = await startServicesApi();
    const owner = await tab(undefined, { user: 'u1' });
    const stranger = await tab(undefined, { user: 'u2' });
    const signedOut = await tab(owner.device);
    const local = await tab(undefined, {});
    await createFrom(owner);
    await createFrom(local);
    const sameUser = await tab(undefined, { user: 'u1' });
    await sleep(100);
    expect(stranger.clipboards()).toEqual([]);
    expect(signedOut.clipboards()).toEqual([]);
    expect(sameUser.clipboards()).toHaveLength(1);
  });

  test('a closed one is sent once, closed', async () => {
    api = await startServicesApi();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const watcher = await tab(undefined, { user: 'u1' });
    await watcher.clipboard((c) => c.id === created.id);
    await owner.calls().closeClipboard({ id: created.id, streamId: owner.id });
    await watcher.clipboard((c) => c.state === Clipboard_State.CLOSED);
    await owner
      .calls()
      .closeClipboard({ id: created.id, streamId: owner.id })
      .catch(() => {});
    await sleep(1200);
    const closedEvents = watcher
      .clipboards()
      .filter((c) => c.state === Clipboard_State.CLOSED);
    expect(closedEvents).toHaveLength(1);
  });
});

describe('changes', () => {
  test('changes that come faster than STREAM_EVENT_INTERVAL are merged', async () => {
    api = await startServicesApi();
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const watcher = await tab(undefined, { user: 'u1' });
    await watcher.clipboard((c) => c.id === created.id);
    const args = { id: created.id, streamId: owner.id };
    let last;
    for (let i = 0; i < 5; i++) {
      last = await owner.calls().extendClipboard(args);
    }
    await watcher.clipboard(
      (c) =>
        c.idleExpiresAt?.seconds === last!.idleExpiresAt?.seconds &&
        c.idleExpiresAt?.nanos === last!.idleExpiresAt?.nanos,
    );
    // The one at open, then at most two: one at once and one merged.
    expect(watcher.clipboards().length).toBeLessThanOrEqual(3);
  });

  test('STREAM_EVENT_INTERVAL sets how long a change may wait', async () => {
    api = await startServicesApi({ env: { STREAM_EVENT_INTERVAL: '3s' } });
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const watcher = await tab(undefined, { user: 'u1' });
    await watcher.clipboard((c) => c.id === created.id);
    const args = { id: created.id, streamId: owner.id };
    await owner.calls().extendClipboard(args);
    await sleep(1500);
    // With the default, 1 s, the change would be here by now.
    expect(watcher.clipboards()).toHaveLength(1);
    await owner.calls().closeClipboard(args);
    await watcher.clipboard((c) => c.state === Clipboard_State.CLOSED, 4000);
    expect(watcher.clipboards()).toHaveLength(2);
  });

  test('an owner whose stream ended shows inactive to the others, without any event', async () => {
    api = await startServicesApi({ env: { PRESENCE_TTL: '1s' } });
    const owner = await tab(undefined, { user: 'u1' });
    const created = await createFrom(owner);
    const watcher = await tab(undefined, { user: 'u1' });
    expect(
      (await watcher.clipboard((c) => c.id === created.id)).ownerState,
    ).toBe(MemberState.ACTIVE);
    await owner.close();
    await watcher.clipboard((c) => c.ownerState === MemberState.INACTIVE, 4000);
  });
});
