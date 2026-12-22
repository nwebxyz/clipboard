// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Tier } from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { App } from '../App';
import { EngineProvider } from '../EngineContext';
import { createFakeEngine } from '../testing/fakeEngine';
import {
  accountClipboard,
  joinView,
  memberClipboard,
  ownerClipboard,
} from '../testing/fixtures';
import {
  deferred,
  limitsOf,
  rateLimited,
  renderStart,
} from '../testing/renderStart';
import { CodeLink } from './CodeLink';

/*
 * A `/#CODE` link: the home page with the code in the fragment. On load, and
 * when the fragment changes in a tab that's already open, the code fills in
 * Receive and joins, exactly like typing it.
 */

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const codeField = () =>
  screen.getByRole<HTMLInputElement>('textbox', {
    name: 'Clipboard code',
    hidden: true,
  });

/** The page's address now, as the browser shows it. */
const address = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** Opens `hash` in this tab, as following a link to the same page does. */
async function follow(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    // jsdom fires hashchange in a task of its own.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('a /#CODE link', () => {
  test('on load: fills in Receive and joins, and the fragment goes, the query stays', async () => {
    window.history.replaceState(null, '', '/?user=anonymous#abc-000');
    const { engine } = renderStart({}, <CodeLink />);
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('ABC-000'),
    );
    expect(engine.joinByCode).toHaveBeenCalledTimes(1);
    expect(address()).toBe('/?user=anonymous');
  });

  test('in a tab already open: on hashchange', async () => {
    const { engine } = renderStart({}, <CodeLink />);
    expect(engine.joinByCode).not.toHaveBeenCalled();
    await follow('#7q4-kx9');
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9'),
    );
    expect(address()).toBe('/');
  });

  test('the same link again in this tab joins again', async () => {
    const { engine } = renderStart({}, <CodeLink />);
    await follow('#7Q4-KX9');
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalledTimes(1));
    await follow('#7Q4-KX9');
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalledTimes(2));
  });

  test('anonymous and in a clipboard: the one-clipboard pop-up first', async () => {
    const { engine, user } = renderStart(
      { limits: limitsOf(1), clipboards: [memberClipboard()] },
      <CodeLink />,
    );
    await follow('#7Q4-KX9');
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    expect(engine.joinByCode).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Leave R8F-2ZD and continue',
      }),
    );
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9'),
    );
  });

  test('a fragment that is no code (a page anchor): nothing joins, it stays', async () => {
    window.history.replaceState(null, '', '/#about');
    const { engine } = renderStart({}, <CodeLink />);
    await follow('#home');
    await act(async () => {});
    expect(engine.joinByCode).not.toHaveBeenCalled();
    expect(address()).toBe('/#home');
    expect(codeField()).toHaveValue('');
  });

  test('the page follows links: App joins the code of the address it opens with', async () => {
    window.history.replaceState(null, '', '/#abc-000');
    const engine = createFakeEngine();
    render(
      <EngineProvider engine={engine}>
        <App />
      </EngineProvider>,
    );
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('ABC-000'),
    );
  });
});

describe('going to the clipboard a link joined', () => {
  /** The cards scrolled to, by ID, and whether the start area was still open. */
  let scrolled: { id: string; startAreaOpen: boolean }[];

  beforeEach(() => {
    scrolled = [];
    // jsdom has none.
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push({
        id: this.id,
        startAreaOpen:
          screen.queryByRole('heading', { name: 'Drop anything' }) !== null,
      });
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  function renderPage(engine = createFakeEngine()) {
    render(
      <EngineProvider engine={engine}>
        <App />
      </EngineProvider>,
    );
    return engine;
  }

  /** R8F-2ZD while the join waits for its owner. */
  const waiting = () =>
    memberClipboard({ join: joinView({ phase: 'waiting-answer' }) });

  test("each card's element ID is its code, as in its link", () => {
    renderPage(
      createFakeEngine({ clipboards: [ownerClipboard(), memberClipboard()] }),
    );
    expect(document.getElementById('7Q4-KX9')).toHaveClass('clip');
    expect(document.getElementById('R8F-2ZD')).toHaveClass('clip');
  });

  test('a card with no code yet has no element ID', () => {
    renderPage(
      createFakeEngine({
        clipboards: [ownerClipboard({ clipboard: { code: '' } })],
      }),
    );
    expect(document.querySelector('details.clip')).not.toHaveAttribute('id');
  });

  test('scrolls to it once, after the start area has closed: not before the join went out', async () => {
    window.history.replaceState(null, '', '/#r8f-2zd');
    const engine = createFakeEngine();
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    renderPage(engine);
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalled());
    act(() => engine.set({ clipboards: [waiting()] }));
    expect(scrolled).toEqual([]);
    await act(async () => joined.resolve('clipboard-r8f2zd'));
    expect(scrolled).toEqual([{ id: 'R8F-2ZD', startAreaOpen: false }]);
    // The owner lets it in: the page stays where the person is by then.
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expect(scrolled).toHaveLength(1);
  });

  test('a card that comes after the join went out is scrolled to then', async () => {
    window.history.replaceState(null, '', '/#R8F-2ZD');
    const engine = renderPage();
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalled());
    await act(async () => {});
    expect(scrolled).toEqual([]);
    act(() => engine.set({ clipboards: [waiting()] }));
    expect(scrolled.map((s) => s.id)).toEqual(['R8F-2ZD']);
  });

  test('a link to a clipboard this tab is in already goes to it, past the others', async () => {
    renderPage(
      createFakeEngine({
        user: { id: 'user-sam', name: 'Sam', tier: Tier.FREE },
        clipboards: [accountClipboard(), ownerClipboard(), memberClipboard()],
      }),
    );
    await follow('#R8F-2ZD');
    await waitFor(() => expect(scrolled.map((s) => s.id)).toEqual(['R8F-2ZD']));
  });

  test('a link whose join fails scrolls nowhere: the Receive box says why', async () => {
    window.history.replaceState(null, '', '/#R8F-2ZD');
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    engine.joinByCode.mockRejectedValueOnce(rateLimited());
    renderPage(engine);
    await screen.findByText('Too busy right now. Try again in a moment.');
    expect(scrolled).toEqual([]);
  });

  test('clipboards that open any other way, a typed code included, scroll nowhere', async () => {
    const engine = renderPage();
    const user = userEvent.setup();
    await user.type(codeField(), 'R8F-2ZD{Enter}');
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalled());
    act(() => engine.set({ clipboards: [waiting(), ownerClipboard()] }));
    expect(scrolled).toEqual([]);
  });
});
