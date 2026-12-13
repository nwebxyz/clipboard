import { timestampMs } from '@bufbuild/protobuf/wkt';
import { CLIPBOARD_IDLE_TTL } from '@clipboard/config';
import {
  Clipboard_CloseReason,
  Clipboard_Viewer,
  Item_State,
  Member_Status,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { createFakeEngine } from './fakeEngine.js';
import {
  itemState,
  joinView,
  memberClipboard,
  memberView,
  ownerClipboard,
} from './fixtures.js';

describe('fixtures', () => {
  test('an owner clipboard: open, idle TTL from the config, times from now', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const c = ownerClipboard({ clipboard: { maxDevices: 10 } });
      expect(c.role).toBe('owner');
      expect(c.clipboard.viewer).toBe(Clipboard_Viewer.OWNER);
      expect(c.clipboard.code).toBe('7Q4KX9');
      expect(c.clipboard.maxDevices).toBe(10);
      expect(c.idleTtlMs).toBe(CLIPBOARD_IDLE_TTL);
      const idleExpiresAt = c.clipboard.idleExpiresAt;
      expect(idleExpiresAt && timestampMs(idleExpiresAt)).toBe(
        1_000_000 + CLIPBOARD_IDLE_TTL,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("the snapshot's members follow the member views given", () => {
    const kiwi = memberView();
    const lychee = memberView({
      member: {
        id: 'member-lychee',
        info: { name: 'Lychee' },
        status: Member_Status.PENDING,
      },
      checkCode: '9HXW',
    });
    const c = ownerClipboard({ members: [kiwi, lychee] });
    expect(c.members).toEqual([kiwi, lychee]);
    expect(c.clipboard.members.map((m) => m.id)).toEqual([
      'member-kiwi',
      'member-lychee',
    ]);
    expect(c.clipboard.members[1]?.info?.name).toBe('Lychee');
    expect(c.clipboard.members[1]?.status).toBe(Member_Status.PENDING);
  });

  test("a member clipboard: Papaya's, joined, with this device's entry", () => {
    const c = memberClipboard();
    expect(c.role).toBe('member');
    expect(c.clipboard.owner?.info?.name).toBe('Papaya');
    expect(c.join).toEqual({ phase: 'joined', how: 'code' });
    expect(c.members.map((v) => v.member.deviceId)).toEqual([
      createFakeEngine().getState().self.deviceId,
    ]);
  });

  test('an item: fields merge over the defaults, or no header at all', () => {
    const uploading = itemState({
      mine: true,
      item: { state: Item_State.UPLOADING },
      upload: { sent: 1, total: 2 },
    });
    expect(uploading.item.state).toBe(Item_State.UPLOADING);
    expect(uploading.item.id).toBe('item-report');
    expect(uploading.header?.fileName).toBe('quarterly-report.pdf');
    expect(itemState({ header: null }).header).toBeUndefined();
  });

  test('a code join waits with its check code', () => {
    expect(joinView()).toEqual({
      phase: 'revealed',
      checkCode: 'K7Q2',
      how: 'code',
    });
  });
});

describe('fake engine', () => {
  test('set() replaces the state and tells subscribers; actions are mocks', async () => {
    const engine = createFakeEngine({ loginAvailable: true });
    const before = engine.getState();
    const seen = vi.fn();
    const unsubscribe = engine.subscribe(seen);
    engine.set({ clipboards: [ownerClipboard()] });
    expect(seen).toHaveBeenCalledOnce();
    expect(engine.getState()).not.toBe(before);
    expect(engine.getState().loginAvailable).toBe(true);
    unsubscribe();
    engine.set({ clipboards: [] });
    expect(seen).toHaveBeenCalledOnce();

    await expect(engine.extend('c')).resolves.toBeUndefined();
    expect(engine.extend).toHaveBeenCalledWith('c');
    engine.close.mockRejectedValueOnce(new Error('busy'));
    await expect(engine.close('c')).rejects.toThrow('busy');
  });

  test('emitClosed() reaches onClosed listeners until they unsubscribe', () => {
    const engine = createFakeEngine();
    const closed = vi.fn();
    const off = engine.onClosed(closed);
    engine.emitClosed({ id: 'c', reason: Clipboard_CloseReason.IDLE });
    off();
    engine.emitClosed({ id: 'd', reason: Clipboard_CloseReason.IDLE });
    expect(closed.mock.calls).toEqual([
      [{ id: 'c', reason: Clipboard_CloseReason.IDLE }],
    ]);
  });
});
