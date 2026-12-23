// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  AccessError_Reason,
  AccessErrorSchema,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Event_LimitsSchema,
  Tier,
} from '@clipboard/proto-gen';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { StartError } from '../../client/types';
import { App } from '../App';
import { EngineProvider } from '../EngineContext';
import { createFakeEngine } from '../testing/fakeEngine';
import { resetMedia, setPhone } from '../testing/media';
import {
  deferred,
  limitsOf,
  rateLimited,
  renderStart,
  transferOf,
} from '../testing/renderStart';
import { CreationDisabled } from './CreationDisabled';

const BUSY = 'Too busy right now. Try again in a moment.';
const CREATE_DISABLED =
  'Anonymous sharing is temporarily unavailable. Log in to continue.';
const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
const png = new File(['png'], 'photo.png', { type: 'image/png' });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetMedia();
  // Undo the navigator stand-ins some tests put in.
  Reflect.deleteProperty(navigator, 'platform');
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** The system clipboard as a test sets it, in place of the browser's. */
function setSystemClipboard(value: object) {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
  });
}

const fileInput = () => screen.getByLabelText<HTMLInputElement>('Choose files');
const dropZone = () => {
  const zone = screen
    .getByRole('heading', { name: 'Drop anything' })
    .closest('.drop');
  if (zone === null) {
    throw new Error('no drop zone');
  }
  return zone;
};

describe('the start area', () => {
  test('sits under the hero on the page', () => {
    render(
      <EngineProvider engine={createFakeEngine()}>
        <App />
      </EngineProvider>,
    );
    const main = screen.getByRole('main');
    const hero = within(main).getByRole('heading', { level: 1 });
    const drop = within(main).getByRole('heading', { name: 'Drop anything' });
    expect(
      hero.compareDocumentPosition(drop) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(main).getByRole('heading', { name: 'Receive' }),
    ).toBeVisible();
  });

  test("shows the mockup's drop zone, buttons and note", () => {
    Object.defineProperty(navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    renderStart();
    expect(
      screen.getByText('Files, text, a secret or your clipboard. Or press ⌘V.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choose files' })).toHaveClass(
      'btn-primary',
    );
    for (const name of ['Paste clipboard', 'Text', 'Secret']) {
      expect(screen.getByRole('button', { name })).toHaveClass('btn-outline');
    }
    expect(
      screen.getByText(
        "Starts a new clipboard. Encrypted on this device before it's uploaded.",
      ),
    ).toBeVisible();
  });

  test('names no paste shortcut where there is no keyboard', () => {
    setPhone();
    renderStart();
    expect(
      screen.getByText('Files, text, a secret or your clipboard.'),
    ).toBeVisible();
    expect(screen.queryByText(/Or press/)).toBeNull();
  });

  test('names Ctrl+V off Apple devices', () => {
    Object.defineProperty(navigator, 'platform', {
      value: 'Win32',
      configurable: true,
    });
    renderStart();
    expect(
      screen.getByText(
        'Files, text, a secret or your clipboard. Or press Ctrl+V.',
      ),
    ).toBeVisible();
  });
});

describe('Text and Secret', () => {
  test('Text opens a pop-up; Send starts a clipboard with the text', async () => {
    const { engine, user } = renderStart();
    await user.click(screen.getByRole('button', { name: 'Text' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    const send = within(dialog).getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    const field = within(dialog).getByRole('textbox', { name: 'Text' });
    // Nothing typed goes to a spelling service.
    expect(field).toHaveAttribute('spellcheck', 'false');
    await user.type(field, 'hello{Enter}world');
    await user.click(send);
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'text', text: 'hello\nworld' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('Cancel closes the pop-up and sends nothing', async () => {
    const { engine, user } = renderStart();
    await user.click(screen.getByRole('button', { name: 'Text' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(dialog).getByRole('textbox'), 'draft');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a busy API keeps the text pop-up open, with the text, and Send usable', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(rateLimited());
    await user.click(screen.getByRole('button', { name: 'Text' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send text' });
    await user.type(within(dialog).getByRole('textbox'), 'note');
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(await within(dialog).findByText(BUSY)).toBeVisible();
    expect(within(dialog).getByRole('textbox')).toHaveValue('note');
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    expect(engine.startClipboard).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('Secret hides the field, with a button to show it', async () => {
    const { engine, user } = renderStart();
    await user.click(screen.getByRole('button', { name: 'Secret' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send a secret' });
    const field = within(dialog).getByLabelText('Secret');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('spellcheck', 'false');
    expect(field).toHaveAttribute('autocomplete', 'off');
    await user.click(within(dialog).getByRole('button', { name: 'Show' }));
    expect(field).toHaveAttribute('type', 'text');
    await user.click(within(dialog).getByRole('button', { name: 'Hide' }));
    expect(field).toHaveAttribute('type', 'password');
    await user.type(field, 'hunter2{Enter}');
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'secret', text: 'hunter2' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('files and the system clipboard', () => {
  test('Choose files with two files starts a clipboard with two items', async () => {
    const { engine, user } = renderStart();
    await user.upload(fileInput(), [pdf, png]);
    expect(engine.startClipboard).toHaveBeenCalledWith([
      { kind: 'file', file: pdf },
      { kind: 'image', file: png },
    ]);
    // The same files can be chosen again.
    expect(fileInput().value).toBe('');
  });

  test('Choose files opens the file picker', async () => {
    const { user } = renderStart();
    let opened = 0;
    fileInput().addEventListener('click', () => opened++);
    await user.click(screen.getByRole('button', { name: 'Choose files' }));
    expect(opened).toBe(1);
  });

  test('the upload icon opens the file picker, but not while a start is on its way', async () => {
    const { engine, user } = renderStart();
    const picker = vi
      .spyOn(HTMLInputElement.prototype, 'click')
      .mockImplementation(() => {});
    const icon = dropZone().querySelector('.ic')!;
    await user.click(icon);
    expect(picker).toHaveBeenCalledTimes(1);
    const start = deferred<string>();
    engine.startClipboard.mockReturnValueOnce(start.promise);
    await user.upload(fileInput(), [pdf]);
    picker.mockClear();
    await user.click(icon);
    expect(picker).not.toHaveBeenCalled();
    start.resolve('');
  });

  test('Paste clipboard starts a clipboard with what the system clipboard holds', async () => {
    const { engine, user } = renderStart();
    setSystemClipboard({
      read: async () => [
        { types: ['text/plain'], getType: async () => new Blob(['copied']) },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Paste clipboard' }));
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'copied' },
      ]),
    );
  });

  test('a system clipboard the page may not read: says so and points to the shortcut', async () => {
    const { engine, user } = renderStart();
    setSystemClipboard({
      read: async () => {
        throw new DOMException('Denied', 'NotAllowedError');
      },
    });
    await user.click(screen.getByRole('button', { name: 'Paste clipboard' }));
    expect(
      await screen.findByText(
        "Couldn't read your clipboard. Press Ctrl+V instead.",
      ),
    ).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('on a phone, with no shortcut to press, it points to Text instead', async () => {
    setPhone();
    const { user } = renderStart();
    setSystemClipboard({
      read: async () => {
        throw new DOMException('Denied', 'NotAllowedError');
      },
    });
    await user.click(screen.getByRole('button', { name: 'Paste clipboard' }));
    expect(
      await screen.findByText(
        "Couldn't read your clipboard. Choose Text and paste it there.",
      ),
    ).toBeVisible();
  });

  test('an empty system clipboard: says so', async () => {
    const { engine, user } = renderStart();
    setSystemClipboard({ read: async () => [] });
    await user.click(screen.getByRole('button', { name: 'Paste clipboard' }));
    expect(await screen.findByText('Your clipboard is empty.')).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });
});

describe('a start that fails', () => {
  test('rate limited: says it is busy, the buttons stay usable, and a retry clears it', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(rateLimited());
    await user.upload(fileInput(), [pdf]);
    expect(await screen.findByText(BUSY)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeEnabled();
    await user.upload(fileInput(), [pdf]);
    expect(engine.startClipboard).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByText(BUSY)).toBeNull());
  });

  test('at the account clipboard limit: the limit, with the real number', async () => {
    const { engine, user } = renderStart({ user: SAM, limits: limitsOf(3) });
    engine.startClipboard.mockRejectedValueOnce(
      new ConnectError('Limit.', Code.ResourceExhausted, undefined, [
        {
          desc: ClipboardErrorSchema,
          value: { reason: ClipboardError_Reason.CLIPBOARD_LIMIT },
        },
      ]),
    );
    await user.upload(fileInput(), [pdf]);
    expect(
      await screen.findByText(
        'You can be in 3 clipboards at a time. Leave or close one first.',
      ),
    ).toBeVisible();
  });

  test('anonymous at the clipboard limit: already in a clipboard', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(
      new ConnectError('Limit.', Code.ResourceExhausted, undefined, [
        {
          desc: ClipboardErrorSchema,
          value: { reason: ClipboardError_Reason.CLIPBOARD_LIMIT },
        },
      ]),
    );
    await user.upload(fileInput(), [pdf]);
    expect(
      await screen.findByText("You're already in a clipboard."),
    ).toBeVisible();
  });

  test('login required: the anonymous sharing message', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(
      new ConnectError('Login.', Code.PermissionDenied, undefined, [
        {
          desc: AccessErrorSchema,
          value: { reason: AccessError_Reason.LOGIN_REQUIRED },
        },
      ]),
    );
    await user.upload(fileInput(), [pdf]);
    expect(await screen.findByText(CREATE_DISABLED)).toBeVisible();
  });

  test.each([
    [
      'anonymous, with login',
      { loginAvailable: true },
      'Files over 10 MB need an account',
    ],
    ['anonymous, login off', {}, "Files over 10 MB can't be sent."],
    [
      'signed in',
      { loginAvailable: true, user: SAM },
      "Files over 10 MB can't be sent.",
    ],
  ])(
    "every item too large (%s): the cards' too-large words, in the start area",
    async (_, state, words) => {
      const { engine, user } = renderStart({
        ...state,
        limits: create(Event_LimitsSchema, {
          maxItemSize: 10n * 1024n * 1024n,
        }),
      });
      engine.startClipboard.mockRejectedValueOnce(new StartError('too-large'));
      await user.upload(fileInput(), [pdf]);
      const note = await screen.findByText(words);
      expect(note).toBeVisible();
      expect(note).toHaveAttribute('role', 'alert');
      expect(dropZone().closest('.paper')).toContainElement(note);
      expect(
        screen.getByRole('button', { name: 'Choose files' }),
      ).toBeEnabled();
    },
  );

  test('anything else: try again', async () => {
    const { engine, user } = renderStart();
    engine.startClipboard.mockRejectedValueOnce(new Error('offline'));
    await user.upload(fileInput(), [pdf]);
    expect(
      await screen.findByText("Couldn't start a clipboard. Try again."),
    ).toBeVisible();
  });
});

describe('creation disabled and blocked', () => {
  test('creation disabled: the message and Log in replace the drop zone; Receive still works', async () => {
    const { engine, user } = renderStart({
      createDisabled: true,
      loginAvailable: true,
    });
    expect(screen.getByText(CREATE_DISABLED)).toBeVisible();
    for (const name of ['Choose files', 'Paste clipboard', 'Text', 'Secret']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
    await user.type(
      screen.getByRole('textbox', { name: 'Clipboard code' }),
      '7Q4-KX9',
    );
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9');
  });

  test('creation disabled with login off: the message, no Log in', () => {
    renderStart({ createDisabled: true, loginAvailable: false });
    expect(screen.getByText(CREATE_DISABLED)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
  });

  test('creation disabled: a paste or drop on the page starts nothing', () => {
    const { engine } = renderStart({ createDisabled: true });
    fireEvent.paste(document.body, { clipboardData: transferOf([], 'x') });
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('the compact form for a card shows the same message and Log in', async () => {
    const { engine, user } = renderStart(
      { loginAvailable: true },
      <CreationDisabled compact />,
    );
    const message = screen.getByText(CREATE_DISABLED);
    expect(message.closest('.drop')).toHaveClass('compact');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
  });

  test('blocked: says so, with no controls', () => {
    const { engine } = renderStart({ blocked: true, loginAvailable: true });
    expect(
      screen.getByText('Access from your network is blocked.'),
    ).toBeVisible();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    fireEvent.paste(document.body, { clipboardData: transferOf([], 'x') });
    fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });
});

describe('paste and drop routing', () => {
  const card = (
    <div data-drop-clipboard="clipboard-7q4kx9" data-testid="card">
      <button type="button">Add more</button>
    </div>
  );

  test('⌘V on the page starts a clipboard with what was pasted', async () => {
    const { engine } = renderStart();
    const prevented = !fireEvent.paste(document.body, {
      clipboardData: transferOf([], 'pasted text'),
    });
    expect(prevented).toBe(true);
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'text', text: 'pasted text' },
      ]),
    );
  });

  test('⌘V in a text field types instead', () => {
    const { engine } = renderStart();
    const field = screen.getByRole('textbox', { name: 'Clipboard code' });
    const prevented = !fireEvent.paste(field, {
      clipboardData: transferOf([], '7Q4-KX9'),
    });
    expect(prevented).toBe(false);
    expect(engine.startClipboard).not.toHaveBeenCalled();
    expect(engine.addItems).not.toHaveBeenCalled();
  });

  test('⌘V inside a card goes to that clipboard', async () => {
    const { engine } = renderStart({}, card);
    fireEvent.paste(screen.getByRole('button', { name: 'Add more' }), {
      clipboardData: transferOf([png]),
    });
    await waitFor(() =>
      expect(engine.addItems).toHaveBeenCalledWith('clipboard-7q4kx9', [
        { kind: 'image', file: png },
      ]),
    );
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a paste with nothing in it is left alone', () => {
    const { engine } = renderStart();
    const prevented = !fireEvent.paste(document.body, {
      clipboardData: transferOf([]),
    });
    expect(prevented).toBe(false);
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a drop on the page starts a clipboard; on a card, it goes to that card', async () => {
    const { engine } = renderStart({}, card);
    const prevented = !fireEvent.drop(dropZone(), {
      dataTransfer: transferOf([pdf, png]),
    });
    expect(prevented).toBe(true);
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledWith([
        { kind: 'file', file: pdf },
        { kind: 'image', file: png },
      ]),
    );
    fireEvent.drop(screen.getByTestId('card'), {
      dataTransfer: transferOf([pdf]),
    });
    await waitFor(() =>
      expect(engine.addItems).toHaveBeenCalledWith('clipboard-7q4kx9', [
        { kind: 'file', file: pdf },
      ]),
    );
    expect(engine.startClipboard).toHaveBeenCalledTimes(1);
  });

  test('a file dropped on a text field is refused, not opened in place of the page', () => {
    const { engine } = renderStart();
    const field = screen.getByRole('textbox', { name: 'Clipboard code' });
    expect(fireEvent.dragOver(field, { dataTransfer: transferOf([pdf]) })).toBe(
      false,
    );
    expect(fireEvent.drop(field, { dataTransfer: transferOf([pdf]) })).toBe(
      false,
    );
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('dragging over the page lights up the drop zone; over a card, it does not', () => {
    renderStart({}, card);
    expect(dropZone()).not.toHaveClass('hover');
    fireEvent.dragOver(document.body, { dataTransfer: transferOf([pdf]) });
    expect(dropZone()).toHaveClass('hover');
    fireEvent.dragOver(screen.getByTestId('card'), {
      dataTransfer: transferOf([pdf]),
    });
    expect(dropZone()).not.toHaveClass('hover');
    fireEvent.dragOver(dropZone(), { dataTransfer: transferOf([pdf]) });
    expect(dropZone()).toHaveClass('hover');
    fireEvent.dragLeave(document.body, { dataTransfer: transferOf([pdf]) });
    expect(dropZone()).not.toHaveClass('hover');
    fireEvent.dragOver(dropZone(), { dataTransfer: transferOf([pdf]) });
    fireEvent.drop(dropZone(), { dataTransfer: transferOf([pdf]) });
    expect(dropZone()).not.toHaveClass('hover');
  });
});
