// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ownerClipboard } from '../testing/fixtures';
import {
  deferred,
  limitsOf,
  rateLimited,
  renderStart,
  transferOf,
} from '../testing/renderStart';

const BUSY = 'Too busy right now. Try again in a moment.';
const CREATE_DISABLED =
  'Anonymous sharing is temporarily unavailable. Log in to continue.';
const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
const png = new File(['png'], 'photo.png', { type: 'image/png' });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
});

const button = (name: string) => screen.getByRole('button', { name });
const START_BUTTONS = ['Choose files', 'Paste clipboard', 'Text', 'Secret'];
const pasteText = (text: string, target: Element = document.body) =>
  fireEvent.paste(target, { clipboardData: transferOf([], text) });
const dropZone = () => {
  const zone = screen
    .getByRole('heading', { name: 'Drop anything' })
    .closest('.drop');
  if (zone === null) {
    throw new Error('no drop zone');
  }
  return zone;
};

describe('one start at a time', () => {
  test('a second paste or drop while a start is on its way starts nothing; the buttons wait too', async () => {
    const { engine } = renderStart();
    const started = deferred<string>();
    engine.startClipboard.mockReturnValueOnce(started.promise);
    pasteText('one');
    pasteText('two');
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
    for (const name of START_BUTTONS) {
      expect(button(name)).toBeDisabled();
    }

    await act(async () => started.resolve('clipboard-new'));
    for (const name of START_BUTTONS) {
      expect(button(name)).toBeEnabled();
    }
    expect(engine.startClipboard).toHaveBeenCalledTimes(1);
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'text', text: 'one' },
    ]);

    // Once it's done, the next one starts.
    pasteText('three');
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(2));
  });

  /** A system clipboard whose read waits for the test, counting reads. */
  function slowSystemClipboard() {
    const read = deferred<unknown[]>();
    const counted = { reads: 0 };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: () => {
          counted.reads++;
          return read.promise;
        },
      },
    });
    const holds = (text: string) =>
      act(async () =>
        read.resolve([
          { types: ['text/plain'], getType: async () => new Blob([text]) },
        ]),
      );
    return { counted, holds };
  }

  test('Paste clipboard pressed twice reads and starts once', async () => {
    const { engine } = renderStart();
    const system = slowSystemClipboard();
    fireEvent.click(button('Paste clipboard'));
    fireEvent.click(button('Paste clipboard'));
    expect(button('Paste clipboard')).toBeDisabled();
    await system.holds('copied');
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'copied' },
      ]),
    );
    expect(system.counted.reads).toBe(1);
    expect(engine.startClipboard).toHaveBeenCalledTimes(1);
    expect(button('Paste clipboard')).toBeEnabled();
  });

  test('while Paste clipboard waits to read (a permission prompt), ⌘V still starts', async () => {
    const { engine } = renderStart();
    const system = slowSystemClipboard();
    fireEvent.click(button('Paste clipboard'));
    pasteText('typed');
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'typed' },
      ]),
    );
    expect(button('Choose files')).toBeEnabled();
    await system.holds('copied');
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(2));
    expect(engine.startClipboard).toHaveBeenLastCalledWith([
      { kind: 'text', text: 'copied' },
    ]);
  });

  test('a start that failed lets the next one go', async () => {
    const { engine } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(rateLimited());
    pasteText('one');
    expect(await screen.findByText(BUSY)).toBeVisible();
    pasteText('two');
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(2));
  });
});

describe('what starts nothing', () => {
  test('a paste or drop inside an open Text or Secret pop-up', async () => {
    const { engine, user } = renderStart({}, <div data-testid="page" />);
    for (const [open, name] of [
      ['Text', 'Send text'],
      ['Secret', 'Send a secret'],
    ] as const) {
      await user.click(button(open));
      const dialog = await screen.findByRole('dialog', { name });
      const field = within(dialog).getByLabelText(open);
      expect(pasteText('pasted', field)).toBe(true);
      pasteText('pasted', dialog);
      fireEvent.drop(dialog, { dataTransfer: transferOf([pdf]) });
      fireEvent.drop(field, { dataTransfer: transferOf([], 'dropped') });
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(engine.startClipboard).not.toHaveBeenCalled();
    expect(engine.addItems).not.toHaveBeenCalled();
  });

  test('a second drop while the one-clipboard pop-up is open', async () => {
    const { engine, user } = renderStart({
      limits: limitsOf(1),
      loginAvailable: true,
      clipboards: [ownerClipboard()],
    });
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    const dialog = await screen.findByRole('dialog', {
      name: "You're already in a clipboard",
    });
    fireEvent.drop(dialog, { dataTransfer: transferOf([png]) });
    fireEvent.drop(document.body, { dataTransfer: transferOf([png]) });
    pasteText('more');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(
      within(dialog).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'file', file: pdf },
    ]);
  });

  test('a drag that began on the page: a selection, a link or the logo', async () => {
    const { engine } = renderStart();
    const heading = screen.getByRole('heading', { name: 'Drop anything' });
    const text = transferOf([], 'Drop anything');
    fireEvent.dragStart(heading, { dataTransfer: text });
    expect(fireEvent.dragOver(document.body, { dataTransfer: text })).toBe(
      true,
    );
    expect(dropZone()).not.toHaveClass('hover');
    expect(fireEvent.drop(dropZone(), { dataTransfer: text })).toBe(true);
    fireEvent.dragEnd(heading, { dataTransfer: text });
    expect(engine.startClipboard).not.toHaveBeenCalled();

    // A drag from outside the page afterwards drops as usual.
    const from = transferOf([], 'from another app');
    expect(fireEvent.dragOver(document.body, { dataTransfer: from })).toBe(
      false,
    );
    expect(dropZone()).toHaveClass('hover');
    expect(fireEvent.drop(dropZone(), { dataTransfer: from })).toBe(false);
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'from another app' },
      ]),
    );
  });
});

describe('a drag from the page that never ends', () => {
  /** A drag from outside the page: it lights up the zone and starts. */
  async function expectOutsideDragStarts(
    startClipboard: ReturnType<typeof renderStart>['engine']['startClipboard'],
  ) {
    const from = transferOf([], 'from another app');
    expect(fireEvent.dragOver(document.body, { dataTransfer: from })).toBe(
      false,
    );
    expect(dropZone()).toHaveClass('hover');
    expect(fireEvent.drop(dropZone(), { dataTransfer: from })).toBe(false);
    await waitFor(() =>
      expect(startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'from another app' },
      ]),
    );
  }

  test('dropped in a text field: later drags from outside drop as usual', async () => {
    const { engine } = renderStart();
    const heading = screen.getByRole('heading', { name: 'Drop anything' });
    const text = transferOf([], 'Drop anything');
    fireEvent.dragStart(heading, { dataTransfer: text });
    const field = screen.getByRole('textbox', { name: 'Clipboard code' });
    // The browser types it in; no dragend reaches the page.
    expect(fireEvent.drop(field, { dataTransfer: text })).toBe(true);
    await expectOutsideDragStarts(engine.startClipboard);
  });

  test('a file dragged in is routed even so: it never began on the page', async () => {
    const { engine } = renderStart();
    const heading = screen.getByRole('heading', { name: 'Drop anything' });
    // Its dragend never reaches the page (the dragged node went).
    fireEvent.dragStart(heading, { dataTransfer: transferOf([], 'x') });
    const file = transferOf([pdf]);
    expect(fireEvent.dragOver(document.body, { dataTransfer: file })).toBe(
      false,
    );
    expect(dropZone()).toHaveClass('hover');
    expect(fireEvent.drop(dropZone(), { dataTransfer: file })).toBe(false);
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'file', file: pdf },
      ]),
    );
    // And the stuck drag is over: text from outside drops as usual too.
    await expectOutsideDragStarts(engine.startClipboard);
  });

  test('cancelled as it began: it was never a drag', async () => {
    const { engine } = renderStart(
      {},
      <div
        draggable
        data-testid="cancels"
        onDragStart={(e) => e.preventDefault()}
      />,
    );
    fireEvent.dragStart(screen.getByTestId('cancels'), {
      dataTransfer: transferOf([], 'x'),
    });
    await expectOutsideDragStarts(engine.startClipboard);
  });
});

describe('the Text and Secret pop-ups', () => {
  test('creation disabled while one is open: Send says so, and sends nothing', async () => {
    const { engine, user } = renderStart({ loginAvailable: true });
    await user.click(button('Text'));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(dialog).getByRole('textbox'), 'note');
    act(() => engine.set({ createDisabled: true }));
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(await within(dialog).findByText(CREATE_DISABLED)).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('an error is tied to the field it is about', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(rateLimited());
    await user.click(button('Text'));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    const field = within(dialog).getByRole('textbox', { name: 'Text' });
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await user.type(field, 'note');
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    await within(dialog).findByText(BUSY);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(BUSY);
  });

  test("Secret's Show and Hide name the field they act on", async () => {
    const { user } = renderStart();
    await user.click(button('Secret'));
    const dialog = await screen.findByRole('dialog', { name: 'Send a secret' });
    const field = within(dialog).getByLabelText('Secret');
    expect(field.id).not.toBe('');
    const show = within(dialog).getByRole('button', { name: 'Show' });
    expect(show).toHaveAttribute('aria-controls', field.id);
    // Its label is its state: no aria-pressed as well.
    expect(show).not.toHaveAttribute('aria-pressed');
    await user.click(show);
    expect(field).toHaveAttribute('type', 'text');
    const hide = within(dialog).getByRole('button', { name: 'Hide' });
    expect(hide).toHaveAttribute('aria-controls', field.id);
    await user.click(hide);
    expect(field).toHaveAttribute('type', 'password');
  });

  test.each(['Send', 'Cancel'])(
    'after %s, the secret is nowhere in the page',
    async (action) => {
      const { user } = renderStart();
      await user.click(button('Secret'));
      const dialog = await screen.findByRole('dialog', {
        name: 'Send a secret',
      });
      await user.type(within(dialog).getByLabelText('Secret'), 'hunter2');
      await user.click(within(dialog).getByRole('button', { name: 'Show' }));
      await user.click(within(dialog).getByRole('button', { name: action }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.body.innerHTML).not.toContain('hunter2');
      expect(document.body.textContent).not.toContain('hunter2');
      for (const input of document.querySelectorAll('input, textarea')) {
        expect((input as HTMLInputElement).value).not.toContain('hunter2');
      }
    },
  );
});
