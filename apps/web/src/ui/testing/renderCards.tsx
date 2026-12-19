import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { ClipboardState, EngineState } from '../../client/types';
import { AppProviders } from '../App';
import { Clipboards } from '../cards/Clipboards';
import { EngineProvider } from '../EngineContext';
import { StartArea } from '../start/StartArea';
import { createFakeEngine } from './fakeEngine';

/*
 * Renders the clipboards band as App does: inside the page's providers,
 * after the start area (which routes the page's pastes and drops), with a
 * fake engine holding `clipboards` and `state`.
 */
export function renderCards(
  clipboards: ClipboardState[],
  state: Partial<EngineState> = {},
  { fakeTimers = false }: { fakeTimers?: boolean } = {},
) {
  const engine = createFakeEngine({ ...state, clipboards });
  const user = userEvent.setup(
    fakeTimers ? { advanceTimers: (ms) => vi.advanceTimersByTime(ms) } : {},
  );
  render(
    <EngineProvider engine={engine}>
      <AppProviders>
        <StartArea />
        <Clipboards />
      </AppProviders>
    </EngineProvider>,
  );
  return { engine, user };
}

/** The card of clipboard `id`: its `details.clip`. */
export function cardOf(id: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(
    `details.clip[data-clipboard="${id}"]`,
  );
  if (card === null) {
    throw new Error(`no card for ${id}`);
  }
  return card;
}

/** The member row whose name line (`.dn`) has `text`. */
export function rowOf(text: string | RegExp): HTMLElement {
  const name = screen.getByText(
    (_, el) =>
      el?.classList.contains('dn') === true &&
      (typeof text === 'string'
        ? (el.textContent ?? '').includes(text)
        : text.test(el.textContent ?? '')),
  );
  const row = name.closest<HTMLElement>('.member');
  if (row === null) {
    throw new Error('no member row');
  }
  return row;
}

/**
 * The system clipboard as a test sets it, in place of the browser's. Set it
 * after rendering: user-event puts its own in when it's set up.
 */
export function setSystemClipboard(value: object): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}
