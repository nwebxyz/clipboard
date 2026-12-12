import { create } from '@bufbuild/protobuf';
import { generateClipboardKeyPair } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardSchema,
  Member_Status,
} from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { createKeyring } from './keyring.js';
import type { ClipboardState } from './types.js';

/* Ownership is the tab's own record, never a snapshot's viewer. */

const snapshot = (viewer: Clipboard_Viewer, closed = false): Clipboard =>
  create(ClipboardSchema, {
    id: 'c1',
    viewer,
    ...(closed ? { state: Clipboard_State.CLOSED } : {}),
    members: [{ id: 'm1', status: Member_Status.PENDING }],
  });

const card = (role: ClipboardState['role']) => ({ role }) as ClipboardState;

describe('the keyring', () => {
  test('owns a clipboard once, and never after it closed', async () => {
    const k = createKeyring();
    const a = await generateClipboardKeyPair();
    const b = await generateClipboardKeyPair();
    expect(k.own('c1', a)).toBe(true);
    expect(k.own('c1', b)).toBe(false);
    expect(k.ownerKeyPairOf('c1')).toBe(a);
    k.close('c1');
    expect(k.ownerKeyPairOf('c1')).toBeUndefined();
    expect(k.own('c1', b)).toBe(false);
    expect(k.mayOwn('c1')).toBe(false);
    // Forgotten, an owned clipboard still can't be owned again.
    expect(k.own('c2', a)).toBe(true);
    k.forget('c2');
    expect(k.own('c2', b)).toBe(false);
  });

  test("keeps a member key pair apart from the owner's", async () => {
    const k = createKeyring();
    const pair = await generateClipboardKeyPair();
    k.setMemberKeyPair('c1', pair);
    expect(k.ownerKeyPairOf('c1')).toBeUndefined();
    expect(k.memberKeyPairOf('c1')).toBe(pair);
    expect(k.holds('c1')).toBe(true);
    expect(k.roleIn(snapshot(Clipboard_Viewer.OWNER), card('member'))).toBe(
      undefined,
    );
  });

  test('gives the owner role only where the tab owns the clipboard', async () => {
    const k = createKeyring();
    const open = (v: Clipboard_Viewer, existing?: ClipboardState) =>
      k.roleIn(snapshot(v), existing);
    expect(open(Clipboard_Viewer.OWNER)).toBeUndefined();
    expect(open(Clipboard_Viewer.MEMBER)).toBe('member');
    // A close counts, but names no owner the tab doesn't know.
    const closed = snapshot(Clipboard_Viewer.OWNER, true);
    expect(k.roleIn(closed, card('member'))).toBe('member');
    expect(k.roleIn(closed, undefined)).toBe('none');

    k.own('c1', await generateClipboardKeyPair());
    expect(open(Clipboard_Viewer.OWNER)).toBe('owner');
    expect(open(Clipboard_Viewer.MEMBER, card('owner'))).toBeUndefined();
    const closedAsMember = snapshot(Clipboard_Viewer.MEMBER, true);
    expect(k.roleIn(closedAsMember, card('owner'))).toBe('owner');
  });
});
