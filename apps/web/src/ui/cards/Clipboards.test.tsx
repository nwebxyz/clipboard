// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  Clipboard_Viewer,
  Member_Status,
  Member_Via,
  MemberState,
  Tier,
} from '@clipboard/proto-gen';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClipboardState } from '../../client/types.js';
import { App } from '../App.js';
import { EngineProvider } from '../EngineContext.js';
import { createFakeEngine } from '../testing/fakeEngine.js';
import {
  ACCOUNT_CLIPBOARD_ID,
  accountClipboard,
  joinView,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
  selfMember,
} from '../testing/fixtures.js';
import { cardOf, renderCards } from '../testing/renderCards.js';
import { transferOf } from '../testing/renderStart.js';

afterEach(cleanup);

const cards = () =>
  [...document.querySelectorAll('.clips > details.clip')].map((c) =>
    c.getAttribute('data-clipboard'),
  );

describe('the clipboards band', () => {
  test('one card per clipboard, in the engine’s order (newest first), never re-sorted', () => {
    const older = ownerClipboard({
      clipboard: { id: 'clipboard-older', code: 'H3T9QE' },
    });
    renderCards([memberClipboard(), ownerClipboard(), older]);
    expect(cards()).toEqual([
      MEMBER_CLIPBOARD_ID,
      OWNER_CLIPBOARD_ID,
      'clipboard-older',
    ]);
    cleanup();
    renderCards([older, ownerClipboard(), memberClipboard()]);
    expect(cards()).toEqual([
      'clipboard-older',
      OWNER_CLIPBOARD_ID,
      MEMBER_CLIPBOARD_ID,
    ]);
  });

  test('each clipboard gets the card for how this tab is in it', () => {
    const otherTab = memberClipboard({
      role: 'other-tab',
      members: [],
      join: undefined,
      clipboard: { id: 'clipboard-other', viewer: Clipboard_Viewer.OTHER_TAB },
    });
    const waiting = accountClipboard({
      join: { phase: 'ended', error: 'owner-inactive' },
    });
    renderCards([ownerClipboard(), memberClipboard(), otherTab, waiting], {
      user: { id: 'user-sam', name: 'Sam', tier: Tier.FREE },
    });
    const owner = cardOf(OWNER_CLIPBOARD_ID);
    expect(owner).toHaveTextContent('Started here');
    expect(owner).toHaveAttribute('data-drop-clipboard', OWNER_CLIPBOARD_ID);
    const member = cardOf(MEMBER_CLIPBOARD_ID);
    expect(member).toHaveTextContent('From Papaya');
    expect(member).toHaveTextContent('Sent to Papaya');
    expect(member).toHaveAttribute('data-drop-clipboard', MEMBER_CLIPBOARD_ID);
    expect(cardOf('clipboard-other')).toHaveTextContent('Open in another tab');
    expect(cardOf(ACCOUNT_CLIPBOARD_ID)).toHaveTextContent(
      'Open clipboard.now on Work MacBook so this device can join',
    );
    // Only what's live opens on its own.
    expect(cards().filter((id) => cardOf(id!).hasAttribute('open'))).toEqual([
      OWNER_CLIPBOARD_ID,
      MEMBER_CLIPBOARD_ID,
    ]);
  });

  test('no clipboards, no band', () => {
    renderCards([]);
    expect(document.querySelector('.clips')).toBeNull();
  });

  test('the page shows it on the grey band, after the start area', () => {
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    render(
      <EngineProvider engine={engine}>
        <App />
      </EngineProvider>,
    );
    const band = document.querySelector('main .wrap > .clips');
    expect(band).not.toBeNull();
    expect(band!.previousElementSibling).toHaveClass('start');
    expect(
      screen.getByRole('heading', { name: 'Clipboard 7Q4-KX9' }),
    ).toBeInTheDocument();
  });
});

describe('a drop or paste over a card that takes no items', () => {
  const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };
  const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
  const cases: [string, ClipboardState][] = [
    [
      'a code whose clipboard closed',
      memberClipboard({
        role: 'none',
        members: [],
        clipboard: { id: 'code:7Q4KX9', code: '7Q4KX9', owner: undefined },
        join: { phase: 'ended', error: 'closed', how: 'code' },
      }),
    ],
    [
      'an owner who left',
      memberClipboard({ clipboard: { ownerState: MemberState.GONE } }),
    ],
    [
      'a join waiting for the owner',
      memberClipboard({
        members: [selfMember({ status: Member_Status.PENDING })],
        join: joinView(),
      }),
    ],
    [
      'an invite',
      memberClipboard({
        members: [
          selfMember({ via: Member_Via.INVITE, status: Member_Status.INVITED }),
        ],
        join: joinView(),
      }),
    ],
    [
      'a join that ended',
      memberClipboard({
        role: 'none',
        members: [],
        join: { phase: 'ended', error: 'full', how: 'code' },
      }),
    ],
    [
      'an own device whose owner is inactive',
      accountClipboard({
        clipboard: { ownerState: MemberState.INACTIVE },
        join: { phase: 'ended', error: 'owner-inactive' },
      }),
    ],
    [
      'another tab',
      memberClipboard({
        role: 'other-tab',
        members: [],
        join: undefined,
        clipboard: { viewer: Clipboard_Viewer.OTHER_TAB },
      }),
    ],
  ];

  test.each(cases)(
    '%s: refused, with no new clipboard and nothing added',
    async (_, state) => {
      const { engine } = renderCards([state], { user: SAM });
      const card = document.querySelector<HTMLElement>('details.clip')!;
      expect(card).toHaveAttribute('data-no-drop');
      expect(card).not.toHaveAttribute('data-drop-clipboard');
      const inside = card.querySelector('summary')!;

      // The drag is refused: the browser won't open the file in the page.
      const over = transferOf([pdf]);
      expect(fireEvent.dragOver(inside, { dataTransfer: over })).toBe(false);
      expect((over as { dropEffect?: string }).dropEffect).toBe('none');
      expect(document.querySelector('.drop.hover')).toBeNull();
      expect(fireEvent.drop(inside, { dataTransfer: transferOf([pdf]) })).toBe(
        false,
      );
      // A paste is left alone.
      expect(
        fireEvent.paste(inside, { clipboardData: transferOf([], 'a note') }),
      ).toBe(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(engine.startClipboard).not.toHaveBeenCalled();
      expect(engine.addItems).not.toHaveBeenCalled();
    },
  );

  test('elsewhere on the page, a drop still starts a new clipboard', async () => {
    const { engine } = renderCards([cases[0]![1]], { user: SAM });
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'file', file: pdf },
      ]),
    );
  });

  test('a card that takes items is not refused', () => {
    renderCards([ownerClipboard(), memberClipboard()]);
    expect(cardOf(OWNER_CLIPBOARD_ID)).not.toHaveAttribute('data-no-drop');
    expect(cardOf(MEMBER_CLIPBOARD_ID)).not.toHaveAttribute('data-no-drop');
  });
});
