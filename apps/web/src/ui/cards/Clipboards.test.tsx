// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { App } from '../App.js';
import { EngineProvider } from '../EngineContext.js';
import { createFakeEngine } from '../testing/fakeEngine.js';
import {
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

  test('the owner card for a clipboard this tab owns; other roles wait for theirs', () => {
    renderCards([ownerClipboard(), memberClipboard()]);
    expect(cardOf(OWNER_CLIPBOARD_ID).querySelector('.cbody')).not.toBeNull();
    const member = cardOf(MEMBER_CLIPBOARD_ID);
    expect(member).toHaveTextContent('Clipboard R8F-2ZD');
    expect(member).not.toHaveAttribute('data-drop-clipboard');
    expect(member.querySelector('.cbody')).toBeNull();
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
