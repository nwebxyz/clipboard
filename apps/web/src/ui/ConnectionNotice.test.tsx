// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { EngineState } from '../client/types.js';
import { App } from './App.js';
import { EngineProvider } from './EngineContext.js';
import { BLOCKED_MESSAGE } from './messages.js';
import { createFakeEngine } from './testing/fakeEngine.js';
import { ownerClipboard } from './testing/fixtures.js';

/*
 * The stream's state, above the clipboards band (docs/devices.md and
 * docs/clipboards.md, "Errors the client acts on": too many streams on this
 * IP says the network is busy). Nothing while it connects or is open; a
 * network the API blocked has its own message in the start area.
 */

afterEach(cleanup);

const BUSY = 'This network is busy. Trying again in a moment.';
const RECONNECTING = 'Reconnecting…';

function renderApp(state: Partial<EngineState>) {
  const engine = createFakeEngine(state);
  const { container } = render(
    <EngineProvider engine={engine}>
      <App />
    </EngineProvider>,
  );
  return { engine, container };
}

describe('the connection notice', () => {
  test('busy: says the network is busy, above the clipboards band', () => {
    const { container } = renderApp({
      connection: 'busy',
      clipboards: [ownerClipboard()],
    });
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent(BUSY);
    const band = container.querySelector('.clips');
    expect(band).not.toBeNull();
    expect(
      notice.compareDocumentPosition(band!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const start = container.querySelector('.start');
    expect(
      start!.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('busy with no clipboards yet: it still says so', () => {
    renderApp({ connection: 'busy' });
    expect(screen.getByRole('status')).toHaveTextContent(BUSY);
  });

  test('reconnecting: says so', () => {
    renderApp({ connection: 'reconnecting' });
    expect(screen.getByRole('status')).toHaveTextContent(RECONNECTING);
  });

  test.each(['connecting', 'open', 'stopped'] as const)(
    '%s: nothing',
    (connection) => {
      renderApp({ connection, clipboards: [ownerClipboard()] });
      expect(screen.queryByText(BUSY)).not.toBeInTheDocument();
      expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
    },
  );

  test('blocked: only the blocked message, nothing about the connection', () => {
    renderApp({ connection: 'stopped', blocked: true });
    expect(screen.getByText(BLOCKED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(BUSY)).not.toBeInTheDocument();
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
  });

  test('follows the stream: busy, then open, and it goes', () => {
    const { engine } = renderApp({ connection: 'busy' });
    expect(screen.getByText(BUSY)).toBeInTheDocument();
    act(() => engine.set({ connection: 'reconnecting' }));
    expect(screen.getByText(RECONNECTING)).toBeInTheDocument();
    expect(screen.queryByText(BUSY)).not.toBeInTheDocument();
    act(() => engine.set({ connection: 'open' }));
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
  });
});
