// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  Clipboard_Viewer,
  Member_Status,
  Member_Via,
  Tier,
} from '@clipboard/proto-gen';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type {
  ClipboardState,
  JoinProgress,
  JoinView,
} from '../../client/types.js';
import {
  ACCOUNT_CLIPBOARD_ID,
  accountClipboard,
  joinView,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  selfMember,
} from '../testing/fixtures.js';
import { cardOf, renderCards } from '../testing/renderCards.js';
import { deferred, limitsOf, rateLimited } from '../testing/renderStart.js';

/*
 * The cards of joins that wait or ended: a code join, one of the account's
 * own devices, an invite, and what each shows when it's refused.
 */

const BUSY = 'Too busy right now. Try again in a moment.';
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

afterEach(cleanup);

const card = () => cardOf(MEMBER_CLIPBOARD_ID);
const account = () => cardOf(ACCOUNT_CLIPBOARD_ID);

/** A code join this tab started, refused or ended: no entry of its own. */
const ended = (join: JoinProgress) =>
  memberClipboard({
    role: 'none',
    members: [],
    join: { ...join, how: 'code' },
  });

describe('a code join waiting', () => {
  test('from the lookup on, before the stream shows this tab’s entry', () => {
    renderCards([
      memberClipboard({
        role: 'none',
        members: [],
        clipboard: { viewer: Clipboard_Viewer.NONE },
        join: { phase: 'committing', how: 'code' },
      }),
    ]);
    expect(
      within(card()).getByRole('heading', {
        name: 'Waiting for Papaya to let you in',
      }),
    ).toBeInTheDocument();
    expect(
      within(card()).getByRole('button', { name: 'Cancel' }),
    ).toBeEnabled();
  });

  test('Cancel rate limited: the busy message, Cancel stays usable', async () => {
    const { engine, user } = renderCards([
      memberClipboard({
        members: [selfMember({ status: Member_Status.PENDING })],
        join: joinView(),
      }),
    ]);
    engine.cancelJoin.mockRejectedValueOnce(rateLimited());
    const cancel = within(card()).getByRole('button', { name: 'Cancel' });
    await user.click(cancel);
    expect(await within(card()).findByRole('alert')).toHaveTextContent(BUSY);
    expect(cancel).toBeEnabled();
  });
});

describe('a join that ended, or was refused', () => {
  test.each<[JoinView['error'], string]>([
    ['not-found', 'No clipboard with this code'],
    ['too-many-requests', 'Too many requests to join. Try again later.'],
    ['rejected', 'Papaya rejected your request'],
    ['cancelled', 'Your request was cancelled'],
  ])('%s: "%s", and Dismiss', async (error, text) => {
    const { engine, user } = renderCards([ended({ phase: 'ended', error })]);
    expect(within(card()).getByText(text)).toBeVisible();
    await user.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('the clipboard limit when signed in says the limit', () => {
    renderCards([ended({ phase: 'ended', error: 'clipboard-limit' })], {
      user: SAM,
      limits: limitsOf(3),
    });
    expect(
      within(card()).getByText(
        'You can be in 3 clipboards at a time. Leave or close one first.',
      ),
    ).toBeVisible();
  });

  test('another tab took it: "Open in another tab", open, with Dismiss', async () => {
    const { engine, user } = renderCards([
      ended({ phase: 'ended', error: 'other-tab' }),
    ]);
    expect(card()).toHaveAttribute('open');
    expect(card().querySelector('.timer.warn')).toHaveTextContent(
      'Open in another tab',
    );
    await user.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('a code lookup another tab holds: the message, with Dismiss', async () => {
    const { engine, user } = renderCards([
      memberClipboard({
        role: 'none',
        members: [],
        clipboard: { id: 'code:7Q4KX9', code: '7Q4KX9', owner: undefined },
        join: { phase: 'ended', error: 'other-tab', how: 'code' },
      }),
    ]);
    const lookup = cardOf('code:7Q4KX9');
    expect(lookup.querySelector('.timer.warn')).toHaveTextContent(
      'Open in another tab',
    );
    await user.click(within(lookup).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith('code:7Q4KX9');
  });
});

describe('one of the account’s clipboards', () => {
  test('nothing started yet: waiting, with no code and no button', () => {
    renderCards([accountClipboard()], { user: SAM });
    expect(
      within(account()).getByRole('heading', {
        name: 'Waiting for Work MacBook to trust this device',
      }),
    ).toBeInTheDocument();
    expect(account().querySelector('.check')).toBeNull();
    expect(within(account()).queryByRole('button')).toBeNull();
  });

  test('a known device whose key changed: the warning, and no join by itself', () => {
    const { engine } = renderCards(
      [accountClipboard({ join: { phase: 'ended', warning: 'key-changed' } })],
      { user: SAM },
    );
    const box = account().querySelector('.timer.warn');
    expect(box).toHaveTextContent(
      "Work MacBook's key has changed. This device doesn't join it by itself. You can still join with the code.",
    );
    expect(account()).toHaveAttribute('open');
    expect(
      within(account()).getByRole('button', { name: 'Close clipboard' }),
    ).toBeEnabled();
    expect(engine.joinByCode).not.toHaveBeenCalled();
    expect(engine.cancelJoin).not.toHaveBeenCalled();
  });

  test('joining with the code all the same: waiting, with the warning still shown', () => {
    renderCards(
      [
        accountClipboard({
          join: {
            phase: 'revealed',
            checkCode: 'K7Q2',
            warning: 'key-changed',
          },
        }),
      ],
      { user: SAM },
    );
    expect(
      within(account()).getByRole('heading', {
        name: 'Waiting for Work MacBook to trust this device',
      }),
    ).toBeInTheDocument();
    expect(
      within(account()).getByText("Work MacBook's key has changed"),
    ).toBeVisible();
    expect(account().querySelector('summary .check')).toHaveTextContent(
      'check code K7Q2',
    );
  });

  test.each<[JoinView['error'], string]>([
    ['failed', "Couldn't ask to join. Try again."],
    ['rejected', 'Work MacBook rejected your request'],
    ['full', 'This clipboard is full'],
  ])('a request that ended (%s): "%s", nothing starts again', (error, text) => {
    const { engine } = renderCards(
      [accountClipboard({ join: { phase: 'ended', error } })],
      { user: SAM },
    );
    expect(account().querySelector('.timer.warn')).toHaveTextContent(text);
    expect(
      within(account()).getByRole('button', { name: 'Close clipboard' }),
    ).toBeEnabled();
    expect(engine.joinByCode).not.toHaveBeenCalled();
  });

  test('another tab took it: "Open in another tab", with Close clipboard', () => {
    renderCards(
      [accountClipboard({ join: { phase: 'ended', error: 'other-tab' } })],
      { user: SAM },
    );
    expect(account().querySelector('.timer.warn')).toHaveTextContent(
      'Open in another tab',
    );
    expect(
      within(account()).getByRole('button', { name: 'Close clipboard' }),
    ).toBeEnabled();
  });

  test('a code join that failed with the key warning: both show', () => {
    renderCards(
      [
        accountClipboard({
          join: { phase: 'ended', error: 'failed', warning: 'key-changed' },
        }),
      ],
      { user: SAM },
    );
    const box = account().querySelector('.timer.warn');
    expect(box).toHaveTextContent("Couldn't ask to join. Try again.");
    expect(box).toHaveTextContent("Work MacBook's key has changed.");
    expect(
      within(account()).getByRole('button', { name: 'Close clipboard' }),
    ).toBeEnabled();
  });

  test('a request whose answer was lost, its entry still shown: the error and Close clipboard', async () => {
    const { engine, user } = renderCards(
      [
        accountClipboard({
          role: 'member',
          clipboard: { viewer: Clipboard_Viewer.MEMBER },
          members: [
            selfMember({
              via: Member_Via.ACCOUNT,
              status: Member_Status.PENDING,
            }),
          ],
          join: { phase: 'ended', error: 'failed' },
        }),
      ],
      { user: SAM },
    );
    expect(
      within(account()).queryByRole('heading', {
        name: 'Waiting for Work MacBook to trust this device',
      }),
    ).toBeNull();
    expect(account().querySelector('.timer.warn')).toHaveTextContent(
      "Couldn't ask to join. Try again.",
    );
    await user.click(
      within(account()).getByRole('button', { name: 'Close clipboard' }),
    );
    expect(engine.close).toHaveBeenCalledWith(ACCOUNT_CLIPBOARD_ID);
  });

  test('Close clipboard rate limited: the busy message, Close stays usable', async () => {
    const { engine, user } = renderCards(
      [accountClipboard({ join: { phase: 'ended', error: 'owner-inactive' } })],
      { user: SAM },
    );
    engine.close.mockRejectedValueOnce(rateLimited());
    const close = within(account()).getByRole('button', {
      name: 'Close clipboard',
      hidden: true,
    });
    await user.click(close);
    await waitFor(() =>
      expect(account().querySelector('[role="alert"]')).toHaveTextContent(BUSY),
    );
    expect(close).toBeEnabled();
  });
});

describe('an invite', () => {
  /** Papaya invited this device; its entry as the invite has it. */
  const invited = (
    join: JoinProgress = joinView(),
    status = Member_Status.INVITED,
  ): ClipboardState =>
    memberClipboard({
      members: [selfMember({ via: Member_Via.INVITE, status })],
      join: { ...join, how: 'invite' },
    });

  test('who invites, and the code with its tip', () => {
    renderCards([invited()]);
    expect(
      within(card()).getByRole('heading', {
        name: 'Papaya invites you to a clipboard',
      }),
    ).toBeInTheDocument();
    expect(card().querySelector('.check-big .check')).toHaveAttribute(
      'data-tip',
      "Papaya sees the same code next to the invite. If it's different, decline: someone may be in between.",
    );
  });

  test('before the code is in, Accept waits', () => {
    renderCards([invited({ phase: 'committing' })]);
    expect(card().querySelector('.check')).toBeNull();
    expect(
      within(card()).getByRole('button', { name: 'Accept' }),
    ).toBeDisabled();
    expect(
      within(card()).getByRole('button', { name: 'Decline' }),
    ).toBeEnabled();
  });

  test('Accept while anonymous and in a clipboard asks first', async () => {
    const other = accountClipboard({
      role: 'member',
      clipboard: { onAccount: false, viewer: Clipboard_Viewer.MEMBER },
      members: [selfMember()],
      join: { phase: 'joined' },
    });
    const { engine, user } = renderCards([invited(), other], {
      limits: limitsOf(1),
    });
    await user.click(within(card()).getByRole('button', { name: 'Accept' }));
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    expect(engine.acceptInvite).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave M2P-8RT and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.acceptInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID),
    );
    expect(engine.leave).toHaveBeenCalledWith(ACCOUNT_CLIPBOARD_ID);
  });

  test('Accept cancelled in the pop-up: nothing accepted, nothing said', async () => {
    const other = accountClipboard({
      role: 'member',
      clipboard: { onAccount: false, viewer: Clipboard_Viewer.MEMBER },
      members: [selfMember()],
      join: { phase: 'joined' },
    });
    const { engine, user } = renderCards([invited(), other], {
      limits: limitsOf(1),
    });
    const accept = within(card()).getByRole('button', { name: 'Accept' });
    await user.click(accept);
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.acceptInvite).not.toHaveBeenCalled();
    expect(engine.leave).not.toHaveBeenCalled();
    expect(within(card()).queryByRole('alert')).toBeNull();
    expect(accept).toBeEnabled();
  });

  test.each<[JoinView['error'], string]>([
    ['full', 'This clipboard is full'],
    ['owner-inactive', 'Open clipboard.now on Papaya so this device can join'],
    ['clipboard-limit', "You're already in a clipboard."],
  ])(
    'a refused Accept (%s) shows on the card, the code still there',
    async (error, text) => {
      const { engine, user } = renderCards([invited(joinView({ error }))]);
      expect(within(card()).getByText(text)).toBeVisible();
      expect(card().querySelector('.check-big')).toHaveTextContent('K7Q2');
      await user.click(within(card()).getByRole('button', { name: 'Accept' }));
      await waitFor(() => expect(engine.acceptInvite).toHaveBeenCalled());
    },
  );

  test('Accept rate limited: the busy message, Accept stays usable', async () => {
    const { engine, user } = renderCards([invited()]);
    engine.acceptInvite.mockRejectedValueOnce(rateLimited());
    const accept = within(card()).getByRole('button', { name: 'Accept' });
    await user.click(accept);
    expect(await within(card()).findByRole('alert')).toHaveTextContent(BUSY);
    expect(accept).toBeEnabled();
    expect(engine.acceptInvite).toHaveBeenCalledTimes(1);
  });

  test('Accept waits for its answer: one call at a time', async () => {
    const { engine, user } = renderCards([invited()]);
    const answer = deferred();
    engine.acceptInvite.mockReturnValueOnce(answer.promise);
    const accept = within(card()).getByRole('button', { name: 'Accept' });
    await user.click(accept);
    await waitFor(() => expect(accept).toBeDisabled());
    await user.click(accept);
    expect(engine.acceptInvite).toHaveBeenCalledTimes(1);
    answer.resolve();
    await waitFor(() => expect(accept).toBeEnabled());
  });

  test('a start that didn’t get through: "Couldn\'t ask to join. Try again.", and Accept tries again; Decline still works', async () => {
    const { engine, user } = renderCards([
      invited({ phase: 'ended', error: 'failed' }),
    ]);
    expect(
      within(card()).getByText("Couldn't ask to join. Try again."),
    ).toBeVisible();
    const accept = within(card()).getByRole('button', { name: 'Accept' });
    expect(accept).toBeEnabled();
    await user.click(accept);
    expect(engine.acceptInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
    await user.click(within(card()).getByRole('button', { name: 'Decline' }));
    expect(engine.declineInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('trying a failed start again fails: "Couldn\'t ask to join. Try again." again, Accept stays usable', async () => {
    const { engine, user } = renderCards([
      invited({ phase: 'ended', error: 'failed' }),
    ]);
    engine.acceptInvite.mockRejectedValueOnce(new Error('No key pair.'));
    const accept = within(card()).getByRole('button', { name: 'Accept' });
    await user.click(accept);
    await waitFor(() => expect(engine.acceptInvite).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(accept).toBeEnabled());
    expect(within(card()).getByRole('alert')).toHaveTextContent(
      "Couldn't ask to join. Try again.",
    );
    expect(
      within(card()).queryByText("Couldn't accept the invite. Try again."),
    ).toBeNull();
  });

  test('trying a failed start again rate limited: the busy message', async () => {
    const { engine, user } = renderCards([
      invited({ phase: 'ended', error: 'failed' }),
    ]);
    engine.acceptInvite.mockRejectedValueOnce(rateLimited());
    await user.click(within(card()).getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(within(card()).getByRole('alert')).toHaveTextContent(BUSY),
    );
  });

  test('Accept on a shown code fails: "Couldn\'t accept the invite. Try again."', async () => {
    const { engine, user } = renderCards([invited()]);
    engine.acceptInvite.mockRejectedValueOnce(new Error('offline'));
    await user.click(within(card()).getByRole('button', { name: 'Accept' }));
    expect(await within(card()).findByRole('alert')).toHaveTextContent(
      "Couldn't accept the invite. Try again.",
    );
  });

  test('trying a failed start again goes through the one-clipboard pop-up', async () => {
    const other = accountClipboard({
      role: 'member',
      clipboard: { onAccount: false, viewer: Clipboard_Viewer.MEMBER },
      members: [selfMember()],
      join: { phase: 'joined' },
    });
    const { engine, user } = renderCards(
      [invited({ phase: 'ended', error: 'failed' }), other],
      { limits: limitsOf(1) },
    );
    await user.click(within(card()).getByRole('button', { name: 'Accept' }));
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    expect(engine.acceptInvite).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave M2P-8RT and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.acceptInvite).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID),
    );
  });

  test.each<[string, JoinProgress, Member_Status]>([
    [
      'a failed start whose entry went PENDING',
      { phase: 'ended', error: 'failed' },
      Member_Status.PENDING,
    ],
    [
      'a start refused as full',
      { phase: 'ended', error: 'full' },
      Member_Status.INVITED,
    ],
  ])('%s: Accept stays off, Decline only', (_, join, status) => {
    renderCards([invited(join, status)]);
    expect(
      within(card()).getByRole('button', { name: 'Accept' }),
    ).toBeDisabled();
    expect(
      within(card()).getByRole('button', { name: 'Decline' }),
    ).toBeEnabled();
  });

  test('an invite that ended while shown as a member: the closed card, with Dismiss and no Accept or Decline', async () => {
    const { engine, user } = renderCards([
      invited({ phase: 'ended', error: 'cancelled' }, Member_Status.CANCELLED),
    ]);
    expect(card().querySelector('.timer.warn')).toHaveTextContent(
      'The invite was cancelled',
    );
    expect(within(card()).queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(
      within(card()).queryByRole('button', { name: 'Decline' }),
    ).toBeNull();
    await user.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });

  test('an invite the owner cancelled: "The invite was cancelled", and Dismiss', async () => {
    const { engine, user } = renderCards([
      memberClipboard({
        role: 'none',
        members: [
          selfMember({
            via: Member_Via.INVITE,
            status: Member_Status.CANCELLED,
          }),
        ],
        join: { phase: 'ended', error: 'cancelled', how: 'invite' },
      }),
    ]);
    expect(within(card()).getByText('The invite was cancelled')).toBeVisible();
    await user.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(engine.cancelJoin).toHaveBeenCalledWith(MEMBER_CLIPBOARD_ID);
  });
});
