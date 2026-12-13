import {
  Clipboard_Viewer,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import type { JoinView } from '../../client/types.js';
import {
  accountClipboard,
  joinView,
  memberClipboard,
  selfMember,
} from '../testing/fixtures.js';
import { cardKind, joinHow } from './cardKind.js';

/*
 * Which card a join gets once it's over: one with a way out that works for
 * how this tab joined, never one whose buttons the API would refuse.
 */

/** Papaya invited this device: its entry as the invite has it, and the join. */
const invited = (status: Member_Status, join: JoinView) =>
  memberClipboard({
    members: [selfMember({ via: Member_Via.INVITE, status })],
    join,
  });

describe('an invite that ended', () => {
  test.each<[NonNullable<JoinView['error']>, Member_Status]>([
    ['cancelled', Member_Status.CANCELLED],
    ['declined', Member_Status.DECLINED],
    ['rejected', Member_Status.REJECTED],
  ])('%s, as a member: the closed card', (error, status) => {
    const s = invited(status, { phase: 'ended', error, how: 'invite' });
    expect(s.role).toBe('member');
    expect(cardKind(s)).toBe('ended');
  });

  test('ended by the owner while a stale entry still looks open: the closed card', () => {
    const s = invited(Member_Status.INVITED, {
      phase: 'ended',
      error: 'cancelled',
      how: 'invite',
    });
    expect(cardKind(s)).toBe('ended');
  });

  test.each<[string, Member_Status]>([
    ['INVITED', Member_Status.INVITED],
    ['PENDING', Member_Status.PENDING],
  ])(
    'refused because the clipboard closed, while the snapshot still shows it %s: the closed card (the API would refuse Decline)',
    (_, status) => {
      const s = invited(status, {
        phase: 'ended',
        error: 'closed',
        how: 'invite',
      });
      expect(s.role).toBe('member');
      expect(cardKind(s)).toBe('ended');
    },
  );

  test('a start that failed while the invite is open keeps the invite card, where Decline works', () => {
    for (const error of ['failed', 'full', 'too-many-requests'] as const) {
      const s = invited(Member_Status.INVITED, {
        phase: 'ended',
        error,
        how: 'invite',
      });
      expect(cardKind(s)).toBe('invite');
    }
  });

  test('a refused Accept, the code still shown: the invite card', () => {
    const s = invited(
      Member_Status.PENDING,
      joinView({ error: 'full', how: 'invite' }),
    );
    expect(cardKind(s)).toBe('invite');
  });
});

describe('a code join that ended', () => {
  test('a member whose code join ended: the closed card', () => {
    const s = memberClipboard({
      members: [selfMember({ status: Member_Status.PENDING })],
      join: { phase: 'ended', error: 'failed', how: 'code' },
    });
    expect(s.role).toBe('member');
    expect(cardKind(s)).toBe('ended');
  });

  test("on a logged-in owner's clipboard, with no entry yet: the closed card, not the own-device one", () => {
    const s = memberClipboard({
      role: 'none',
      members: [],
      clipboard: { viewer: Clipboard_Viewer.NONE, onAccount: true },
      join: { phase: 'ended', error: 'full', how: 'code' },
    });
    expect(joinHow(s)).toBe('code');
    expect(cardKind(s)).toBe('ended');
  });
});

describe('one of the account’s clipboards', () => {
  test('an own-device join that ended: the own-device card', () => {
    const s = accountClipboard({
      join: { phase: 'ended', error: 'failed', how: 'account' },
    });
    expect(joinHow(s)).toBe('account');
    expect(cardKind(s)).toBe('own-device');
  });

  test('its user’s code join, before the stream showed it, that ended: the closed card', () => {
    const s = accountClipboard({
      join: { phase: 'ended', error: 'rejected', how: 'code' },
    });
    expect(cardKind(s)).toBe('ended');
  });

  test('the API’s Via for this tab’s entry comes first', () => {
    const s = accountClipboard({
      role: 'member',
      clipboard: { viewer: Clipboard_Viewer.MEMBER },
      members: [
        selfMember({ via: Member_Via.ACCOUNT, status: Member_Status.PENDING }),
      ],
      join: { phase: 'ended', error: 'failed', how: 'code' },
    });
    expect(joinHow(s)).toBe('account');
    expect(cardKind(s)).toBe('own-device');
  });
});
