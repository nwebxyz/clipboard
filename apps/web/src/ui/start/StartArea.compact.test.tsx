// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Clipboard_State } from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { ClipboardState } from '../../client/types';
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
  transferOf,
} from '../testing/renderStart';
import { CodeLink } from './CodeLink';

/*
 * The start area while this tab is in a clipboard: two buttons, Send and
 * Receive, in place of the drop zone and the code field, and the box one of
 * them opens. With no clipboard, it's the start area of StartArea.test.tsx.
 */

const BUSY = 'Too busy right now. Try again in a moment.';
const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const button = (name: string) => screen.getByRole('button', { name });
const dropHeading = () =>
  screen.queryByRole('heading', { name: 'Drop anything' });
const codeField = () =>
  screen.queryByRole('textbox', { name: 'Clipboard code' });
const fileInput = () => screen.getByLabelText<HTMLInputElement>('Choose files');

/** Neither box is open: only the two buttons. */
function expectOnlyButtons() {
  expect(button('Send')).toHaveAttribute('aria-expanded', 'false');
  expect(button('Receive')).toHaveAttribute('aria-expanded', 'false');
  expect(dropHeading()).toBeNull();
  expect(codeField()).toBeNull();
}

/** The whole start area, as with no clipboard. */
function expectFullStartArea() {
  expect(dropHeading()).toBeVisible();
  expect(codeField()).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Receive' })).toBeNull();
}

describe('when the two buttons show', () => {
  test('with no clipboard: the whole start area, no buttons', () => {
    renderStart();
    expectFullStartArea();
  });

  test.each<[string, ClipboardState]>([
    ['one started here', ownerClipboard()],
    ['one joined', memberClipboard()],
    [
      'one this tab is asking to join',
      accountClipboard({ join: joinView({ phase: 'committing' }) }),
    ],
  ])('in a clipboard (%s): the buttons only', (_, clipboard) => {
    renderStart({ clipboards: [clipboard] });
    expectOnlyButtons();
  });

  test.each<[string, ClipboardState]>([
    [
      'one that has closed',
      ownerClipboard({ clipboard: { state: Clipboard_State.CLOSED } }),
    ],
    ["an own device's, whose owner is inactive", accountClipboard()],
    ['one another tab is in', memberClipboard({ role: 'other-tab' })],
  ])('with only %s: the whole start area', (_, clipboard) => {
    renderStart({ clipboards: [clipboard] });
    expectFullStartArea();
  });

  test('follows the clipboards: buttons once one opens, the whole area once the last closes', () => {
    const { engine } = renderStart();
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expectOnlyButtons();
    act(() => engine.set({ clipboards: [] }));
    expectFullStartArea();
  });

  test('blocked, in a clipboard: the message, no buttons', () => {
    renderStart({ blocked: true, clipboards: [ownerClipboard()] });
    expect(
      screen.getByText('Access from your network is blocked.'),
    ).toBeVisible();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  test('on the page: after the hero, before the clipboards', () => {
    render(
      <EngineProvider
        engine={createFakeEngine({ clipboards: [ownerClipboard()] })}
      >
        <App />
      </EngineProvider>,
    );
    const hero = screen.getByRole('heading', { level: 1 });
    const card = document.querySelector('.clips');
    const send = button('Send');
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(hero.compareDocumentPosition(send) & follows).toBeTruthy();
    expect(send.compareDocumentPosition(card!) & follows).toBeTruthy();
  });
});

describe('the boxes', () => {
  test('Send opens the drop zone; Send again closes it', async () => {
    const { user } = renderStart({ clipboards: [ownerClipboard()] });
    await user.click(button('Send'));
    expect(button('Send')).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('heading', { name: 'Send something new' }),
    ).toBeVisible();
    for (const name of ['Choose files', 'Paste clipboard', 'Text', 'Secret']) {
      expect(button(name)).toBeVisible();
    }
    expect(codeField()).toBeNull();
    await user.click(button('Send'));
    expectOnlyButtons();
  });

  test('Receive opens the code field, ready to type in', async () => {
    const { engine, user } = renderStart({ clipboards: [ownerClipboard()] });
    await user.click(button('Receive'));
    expect(button('Receive')).toHaveAttribute('aria-expanded', 'true');
    expect(codeField()).toHaveFocus();
    expect(dropHeading()).toBeNull();
    await user.keyboard('abc000{Enter}');
    expect(engine.joinByCode).toHaveBeenCalledWith('ABC-000');
  });

  test('with no clipboard, the code field takes no focus by itself', () => {
    renderStart();
    expect(codeField()).not.toHaveFocus();
  });

  test('one box at a time', async () => {
    const { user } = renderStart({ clipboards: [ownerClipboard()] });
    await user.click(button('Send'));
    await user.click(button('Receive'));
    expect(dropHeading()).toBeNull();
    expect(codeField()).toBeVisible();
    await user.click(button('Send'));
    expect(dropHeading()).toBeVisible();
    expect(codeField()).toBeNull();
  });

  test.each(['Send', 'Receive'])(
    'Close closes the %s box, and gives its button the focus back',
    async (name) => {
      const { user } = renderStart({ clipboards: [ownerClipboard()] });
      await user.click(button(name));
      await user.click(button('Close'));
      expectOnlyButtons();
      expect(button(name)).toHaveFocus();
    },
  );

  test.each(['Send', 'Receive'])(
    'the %s box left open when the last clipboard closes is closed for the next one',
    async (name) => {
      const { engine, user } = renderStart({ clipboards: [ownerClipboard()] });
      await user.click(button(name));
      act(() => engine.set({ clipboards: [] }));
      expectFullStartArea();
      act(() => engine.set({ clipboards: [memberClipboard()] }));
      expectOnlyButtons();
    },
  );

  test('the Receive box stays open when its code is deleted', async () => {
    const { user } = renderStart({ clipboards: [ownerClipboard()] });
    await user.click(button('Receive'));
    await user.keyboard('a{Backspace}');
    expect(codeField()).toHaveValue('');
    expect(codeField()).toHaveFocus();
  });

  test('creation disabled: the Send box says so', async () => {
    const { user } = renderStart({
      createDisabled: true,
      loginAvailable: true,
      clipboards: [memberClipboard()],
    });
    await user.click(button('Send'));
    expect(
      screen.getByText(
        'Anonymous sharing is temporarily unavailable. Log in to continue.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Choose files' })).toBeNull();
  });
});

describe('sending', () => {
  test('a start closes the box', async () => {
    const { engine, user } = renderStart({ clipboards: [memberClipboard()] });
    await user.click(button('Send'));
    await user.upload(fileInput(), [pdf]);
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'file', file: pdf },
    ]);
    await waitFor(expectOnlyButtons);
  });

  test('a paste or drop on the page still starts one, with no box open', async () => {
    const { engine } = renderStart({ clipboards: [memberClipboard()] });
    fireEvent.paste(document.body, { clipboardData: transferOf([], 'hi') });
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'hi' },
      ]),
    );
    expectOnlyButtons();
  });

  test('dragging over the page lights up Send', () => {
    renderStart({ clipboards: [memberClipboard()] });
    fireEvent.dragOver(document.body, { dataTransfer: transferOf([pdf]) });
    expect(button('Send')).toHaveClass('hover');
    fireEvent.dragLeave(document.body, { dataTransfer: transferOf([pdf]) });
    expect(button('Send')).not.toHaveClass('hover');
  });

  test('a drop that fails opens the Send box, with the reason; closing it clears it', async () => {
    const { engine, user } = renderStart({ clipboards: [memberClipboard()] });
    engine.startClipboard.mockRejectedValueOnce(rateLimited());
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    expect(await screen.findByText(BUSY)).toBeVisible();
    expect(dropHeading()).toBeVisible();
    await user.click(button('Close'));
    await user.click(button('Send'));
    expect(screen.queryByText(BUSY)).toBeNull();
  });

  test('files picked in a picker opened before a clipboard opened by itself are still sent', async () => {
    const { engine, user } = renderStart();
    const picker = fileInput();
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expectOnlyButtons();
    expect(fileInput()).toBe(picker);
    await user.upload(picker, [pdf]);
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'file', file: pdf },
    ]);
  });

  test('a Text pop-up open when a clipboard opens by itself stays, with its text', async () => {
    const { engine, user } = renderStart();
    await user.click(button('Text'));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(dialog).getByRole('textbox'), 'note');
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expect(within(dialog).getByRole('textbox')).toHaveValue('note');
  });

  test('a first start keeps the whole area until its call returns', async () => {
    const { engine } = renderStart();
    const started = deferred<string>();
    engine.startClipboard.mockReturnValueOnce(started.promise);
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    act(() => engine.set({ clipboards: [ownerClipboard()] }));
    expect(dropHeading()).toBeVisible();
    await act(async () => started.resolve('clipboard-7q4kx9'));
    expectOnlyButtons();
  });

  test('Close and continue, anonymous: the buttons stay while the next one starts', async () => {
    const { engine, user } = renderStart({
      limits: limitsOf(1),
      clipboards: [ownerClipboard()],
    });
    engine.close.mockImplementationOnce(async () => {
      engine.set({ clipboards: [] });
    });
    const started = deferred<string>();
    engine.startClipboard.mockReturnValueOnce(started.promise);
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    await user.click(
      await screen.findByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(dropHeading()).toBeNull();
    expect(button('Send')).toBeVisible();
    await act(async () => {
      engine.set({ clipboards: [memberClipboard()] });
      started.resolve('clipboard-new');
    });
    expectOnlyButtons();
  });
});

describe('receiving', () => {
  test('a join closes the box', async () => {
    const { user } = renderStart({ clipboards: [ownerClipboard()] });
    await user.click(button('Receive'));
    await user.keyboard('7q4kx9{Enter}');
    await waitFor(expectOnlyButtons);
  });

  test('a join that fails keeps the box, the code and the reason', async () => {
    const { engine, user } = renderStart({ clipboards: [memberClipboard()] });
    engine.joinByCode.mockRejectedValueOnce(rateLimited());
    await user.click(button('Receive'));
    await user.keyboard('7q4kx9{Enter}');
    expect(await screen.findByText(BUSY)).toBeVisible();
    expect(codeField()).toHaveValue('7Q4-KX9');
  });

  test('a link that fails opens the Receive box, with its code and the reason', async () => {
    window.history.replaceState(null, '', '/#7Q4-KX9');
    const engine = createFakeEngine({ clipboards: [memberClipboard()] });
    engine.joinByCode.mockRejectedValueOnce(rateLimited());
    render(
      <EngineProvider engine={engine}>
        <App />
      </EngineProvider>,
    );
    expect(await screen.findByText(BUSY)).toBeVisible();
    expect(codeField()).toHaveValue('7Q4-KX9');
  });

  test('a link that joins opens no box', async () => {
    window.history.replaceState(null, '', '/#7Q4-KX9');
    const { engine } = renderStart(
      { clipboards: [memberClipboard()] },
      <CodeLink />,
    );
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalled());
    await act(async () => {});
    expectOnlyButtons();
  });

  test('a code typed and deleted opens no box when a clipboard opens by itself', async () => {
    const { engine, user } = renderStart();
    await user.type(codeField()!, 'a{Backspace}');
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expectOnlyButtons();
  });

  test('a half-typed code stays when a clipboard opens by itself', async () => {
    const { engine, user } = renderStart();
    await user.type(codeField()!, 'abc1');
    act(() => engine.set({ clipboards: [memberClipboard()] }));
    expect(button('Receive')).toHaveAttribute('aria-expanded', 'true');
    expect(codeField()).toHaveValue('ABC-1');
    expect(codeField()).toHaveFocus();
    await user.keyboard('23');
    expect(codeField()).toHaveValue('ABC-123');
  });
});
