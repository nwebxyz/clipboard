import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Clipboard_Viewer,
  Member_Status,
  Member_Via,
  MemberState,
} from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import type { StoredClipboard } from '../../stores/clipboards';
import { clipboardRecord, memberRecord } from '../../testing/clipboardFixtures';
import {
  buildView,
  lookupView,
  ownerStateOf,
  type Tab,
  viewerOf,
} from './views';

/*
 * Who sees what (docs/joining.md, "Who sees what"), on one clipboard with an
 * owner tab, a joined member and an open invite.
 */

const NOW = Date.UTC(2026, 11, 1);
const TTL = 60_000;

function clipboard(): StoredClipboard {
  const record = clipboardRecord({
    id: 'c1',
    now: NOW,
    ownerStreamId: 'owner-tab',
  });
  record.owner!.deviceId = 'owner-device';
  const joined = memberRecord({
    id: 'm1',
    clipboardId: 'c1',
    now: NOW,
    deviceId: 'member-device',
    status: Member_Status.JOINED,
  });
  joined.streamId = 'member-tab';
  const invite = memberRecord({
    id: 'm2',
    clipboardId: 'c1',
    now: NOW,
    deviceId: 'invited-device',
    status: Member_Status.INVITED,
  });
  invite.via = Member_Via.INVITE;
  invite.streamId = '';
  return { record, members: [joined, invite] };
}

const tab = (streamId: string, deviceId: string, userId?: string): Tab => ({
  streamId,
  deviceId,
  userId,
});
const viewer = (c: StoredClipboard, t: Tab, now = NOW) =>
  viewerOf(c, t, now, TTL);
const context = (live: string[] = ['owner-tab', 'member-tab']) => ({
  live: new Set(live),
  now: NOW,
  presenceTtl: TTL,
});

describe('viewerOf', () => {
  test('the owner tab, the member tab and every tab of an invited device', () => {
    const c = clipboard();
    expect(viewer(c, tab('owner-tab', 'owner-device'))).toBe(
      Clipboard_Viewer.OWNER,
    );
    expect(viewer(c, tab('member-tab', 'member-device'))).toBe(
      Clipboard_Viewer.MEMBER,
    );
    expect(viewer(c, tab('any', 'invited-device'))).toBe(
      Clipboard_Viewer.MEMBER,
    );
  });

  test('other tabs of an anonymous clipboard’s devices don’t see it; a stranger neither', () => {
    const c = clipboard();
    expect(viewer(c, tab('owner-tab-2', 'owner-device'))).toBeUndefined();
    expect(viewer(c, tab('member-tab-2', 'member-device'))).toBeUndefined();
    expect(viewer(c, tab('x', 'stranger'))).toBeUndefined();
  });

  test('on the account: the owner user’s other tabs see it, as another tab or a stranger to it', () => {
    const c = clipboard();
    c.record.onAccount = true;
    c.record.ownerUserId = 'u1';
    expect(viewer(c, tab('owner-tab-2', 'owner-device', 'u1'))).toBe(
      Clipboard_Viewer.OTHER_TAB,
    );
    expect(viewer(c, tab('x', 'laptop', 'u1'))).toBe(Clipboard_Viewer.NONE);
    expect(viewer(c, tab('x', 'laptop', 'u2'))).toBeUndefined();
    expect(viewer(c, tab('x', 'laptop'))).toBeUndefined();
  });

  test('once an invite is held, the device’s other tabs see it in another tab', () => {
    const c = clipboard();
    c.members[1]!.status = Member_Status.PENDING;
    c.members[1]!.streamId = 'invited-tab';
    expect(viewer(c, tab('invited-tab', 'invited-device'))).toBe(
      Clipboard_Viewer.MEMBER,
    );
    expect(viewer(c, tab('invited-tab-2', 'invited-device'))).toBe(
      Clipboard_Viewer.OTHER_TAB,
    );
  });

  test('an ended entry is seen for PRESENCE_TTL, then not', () => {
    const c = clipboard();
    c.members[0]!.status = Member_Status.LEFT;
    c.members[0]!.endedAt = timestampFromMs(NOW);
    const member = tab('member-tab', 'member-device');
    expect(viewer(c, member, NOW + TTL - 1)).toBe(Clipboard_Viewer.MEMBER);
    expect(viewer(c, member, NOW + TTL)).toBeUndefined();
  });
});

describe('buildView', () => {
  test('the owner tab gets every entry, with IPs and states', () => {
    const c = clipboard();
    const view = buildView(
      c,
      Clipboard_Viewer.OWNER,
      tab('owner-tab', 'owner-device'),
      context(),
    );
    expect(view.members.map((m) => [m.id, m.state, m.publicIp])).toEqual([
      ['m1', MemberState.ACTIVE, '203.0.113.7'],
      ['m2', MemberState.UNKNOWN, '203.0.113.7'],
    ]);
    expect(view.ownerState).toBe(MemberState.ACTIVE);
    expect(view.ownerPublicKey).toEqual(c.record.ownerPublicKey);
  });

  test('a member tab gets its own entry only, without its IP', () => {
    const c = clipboard();
    const view = buildView(
      c,
      Clipboard_Viewer.MEMBER,
      tab('member-tab', 'member-device'),
      context(['member-tab']),
    );
    expect(view.members.map((m) => m.id)).toEqual(['m1']);
    expect(view.members[0]!.publicIp).toBeUndefined();
    expect(view.ownerState).toBe(MemberState.INACTIVE);
  });

  test('another tab gets no members, keys or signatures; a stranger on the account the keys', () => {
    const c = clipboard();
    c.record.ownerKeySignature = new Uint8Array(64);
    const other = buildView(
      c,
      Clipboard_Viewer.OTHER_TAB,
      tab('t', 'owner-device'),
      context(),
    );
    expect(other.members).toEqual([]);
    expect(other.ownerPublicKey).toEqual(new Uint8Array());
    expect(other.ownerKeySignature).toBeUndefined();
    const none = buildView(
      c,
      Clipboard_Viewer.NONE,
      tab('t', 'laptop'),
      context(),
    );
    expect(none.members).toEqual([]);
    expect(none.ownerKeySignature).toEqual(new Uint8Array(64));
    expect(none.idleExpiresAt).toBeDefined();
  });

  test('the owner is gone once it left with members', () => {
    const c = clipboard();
    c.record.ownerLeftAt = timestampFromMs(NOW);
    expect(ownerStateOf(c, new Set(['owner-tab']))).toBe(MemberState.GONE);
  });
});

test('a lookup shows only what a stranger may see', () => {
  const c = clipboard();
  const view = lookupView(c, new Set(['owner-tab']));
  expect(view.viewer).toBe(Clipboard_Viewer.NONE);
  expect(view.members).toEqual([]);
  expect(view.idleExpiresAt).toBeUndefined();
  expect(view.onAccount).toBe(false);
  expect(view.ownerPublicKey).toEqual(c.record.ownerPublicKey);
  expect(view.ownerState).toBe(MemberState.ACTIVE);
});
