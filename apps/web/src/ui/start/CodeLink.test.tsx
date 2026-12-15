// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { App } from '../App.js';
import { EngineProvider } from '../EngineContext.js';
import { createFakeEngine } from '../testing/fakeEngine.js';
import { memberClipboard } from '../testing/fixtures.js';
import { limitsOf, renderStart } from '../testing/renderStart.js';
import { CodeLink } from './CodeLink.js';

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

  test('anonymous and in a clipboard: the one-clipboard pop-up first, with the code filled in', async () => {
    const { engine, user } = renderStart(
      { limits: limitsOf(1), clipboards: [memberClipboard()] },
      <CodeLink />,
    );
    await follow('#7Q4-KX9');
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    expect(codeField()).toHaveValue('7Q4-KX9');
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
