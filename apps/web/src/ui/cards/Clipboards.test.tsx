// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Clipboard_Viewer, Tier } from '@clipboard/proto-gen';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { App } from '../App.js';
import { EngineProvider } from '../EngineContext.js';
import { createFakeEngine } from '../testing/fakeEngine.js';
import {
  ACCOUNT_CLIPBOARD_ID,
  accountClipboard,
  MEMBER_CLIPBOARD_ID,
  memberClipboard,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../testing/fixtures.js';
import { cardOf, renderCards } from '../testing/renderCards.js';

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
