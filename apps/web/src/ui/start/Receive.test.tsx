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
import { useEffect } from 'react';
import { afterEach, describe, expect, test } from 'vitest';
import { JoinError } from '../../client/types';
import { memberClipboard, ownerClipboard } from '../testing/fixtures';
import {
  deferred,
  limitsOf,
  rateLimited,
  renderStart,
} from '../testing/renderStart';
import { useJoinWithCode } from './Receive';

afterEach(cleanup);

const BUSY = 'Too busy right now. Try again in a moment.';

const codeField = () =>
  screen.getByRole<HTMLInputElement>('textbox', { name: 'Clipboard code' });
const joinButton = () => screen.getByRole('button', { name: 'Join' });

/** What the bootstrap does with a `/#CODE` link: joins with its code once. */
function OpensLink({ code }: { code: string }) {
  const joinWithCode = useJoinWithCode();
  useEffect(() => {
    joinWithCode(code);
  }, [joinWithCode, code]);
  return null;
}

/** A link opened later, when the test presses this. */
function OpensLinkLater({ code }: { code: string }) {
  const joinWithCode = useJoinWithCode();
  return (
    <button type="button" onClick={() => joinWithCode(code)}>
      Open link
    </button>
  );
}

describe('Receive', () => {
  test("shows the mockup's field and copy", () => {
    renderStart();
    expect(screen.getByRole('heading', { name: 'Receive' })).toBeVisible();
    expect(
      screen.getByText(
        'Enter the code shown on the other device. Its owner lets you in.',
      ),
    ).toBeVisible();
    expect(codeField()).toHaveAttribute('placeholder', 'ABC-123');
    expect(codeField()).not.toHaveAttribute('maxlength');
    expect(codeField()).toHaveClass('code-input');
    expect(joinButton()).toHaveClass('btn-primary');
    expect(
      screen.getByText('Or open the link or scan the QR code they share.'),
    ).toBeVisible();
  });

  test('"abc 000" and Join joins with the code as shown, then clears the field', async () => {
    const { engine, user } = renderStart();
    await user.type(codeField(), 'abc 000');
    expect(codeField()).toHaveValue('ABC-000');
    await user.click(joinButton());
    expect(engine.joinByCode).toHaveBeenCalledWith('ABC-000');
    await waitFor(() => expect(codeField()).toHaveValue(''));
  });

  test('the field adds the dash after the third character and removes it again', async () => {
    const { user } = renderStart();
    await user.type(codeField(), 'abc');
    expect(codeField()).toHaveValue('ABC');
    await user.type(codeField(), '1');
    expect(codeField()).toHaveValue('ABC-1');
    await user.type(codeField(), '23');
    expect(codeField()).toHaveValue('ABC-123');
    await user.type(codeField(), '4');
    expect(codeField()).toHaveValue('ABC-123');
    await user.type(codeField(), '{Backspace}{Backspace}{Backspace}');
    expect(codeField()).toHaveValue('ABC');
  });

  test('backspace just after the dash deletes the character before it', async () => {
    const { user } = renderStart();
    await user.type(codeField(), 'abc123');
    await user.type(codeField(), '{Backspace}', {
      initialSelectionStart: 4,
      initialSelectionEnd: 4,
    });
    expect(codeField()).toHaveValue('AB1-23');
    // The caret stays where the deleted character was.
    expect(codeField().selectionStart).toBe(2);
  });

  test('a pasted code or link shows the code with its dash', async () => {
    const { user } = renderStart();
    await user.click(codeField());
    await user.paste(' 7q4 kx9 ');
    expect(codeField()).toHaveValue('7Q4-KX9');
    await user.clear(codeField());
    await user.paste('https://clipboard.example/#7Q4-KX9');
    expect(codeField()).toHaveValue('7Q4-KX9');
  });

  test('Enter in the field joins too', async () => {
    const { engine, user } = renderStart();
    await user.type(codeField(), '7Q4-KX9{Enter}');
    expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9');
  });

  test('an invalid code shows an inline error and calls nothing', async () => {
    const { engine, user } = renderStart();
    await user.type(codeField(), 'abc');
    await user.click(joinButton());
    expect(screen.getByText("This isn't a clipboard code.")).toBeVisible();
    expect(codeField()).toHaveAttribute('aria-invalid', 'true');
    expect(engine.joinByCode).not.toHaveBeenCalled();
    // Typing again clears it.
    await user.type(codeField(), '1');
    expect(screen.queryByText("This isn't a clipboard code.")).toBeNull();
  });

  test('an empty field calls nothing', async () => {
    const { engine, user } = renderStart();
    await user.click(joinButton());
    expect(engine.joinByCode).not.toHaveBeenCalled();
    expect(codeField()).toHaveFocus();
  });

  test('a rate-limited join says it is busy and Join stays usable', async () => {
    const { engine, user } = renderStart();
    engine.joinByCode.mockRejectedValueOnce(rateLimited());
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    expect(await screen.findByText(BUSY)).toBeVisible();
    expect(codeField()).toHaveValue('7Q4-KX9');
    expect(joinButton()).toBeEnabled();
    await user.click(joinButton());
    expect(engine.joinByCode).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByText(BUSY)).toBeNull());
  });

  test('a request that failed otherwise: try again', async () => {
    const { engine, user } = renderStart();
    engine.joinByCode.mockRejectedValueOnce(new Error('offline'));
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    expect(
      await screen.findByText("Couldn't ask to join. Try again."),
    ).toBeVisible();
  });

  test("an own clipboard whose owner device isn't listed yet: says so", async () => {
    const { engine, user } = renderStart();
    engine.joinByCode.mockRejectedValueOnce(new JoinError('owner-not-listed'));
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    expect(
      await screen.findByText(
        "The owner device isn't in My devices yet. Try again in a moment.",
      ),
    ).toBeVisible();
    expect(codeField()).toHaveValue('7Q4-KX9');
    expect(joinButton()).toBeEnabled();
  });
});

describe('joinWithCode (a /#CODE link)', () => {
  test('fills in the field with the code as shown, and joins', async () => {
    const { engine } = renderStart({}, <OpensLink code="7q4kx9" />);
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9'),
    );
  });

  test('anonymous and in a clipboard: asks first', async () => {
    const { engine, user } = renderStart(
      { limits: limitsOf(1), clipboards: [memberClipboard()] },
      <OpensLink code="7Q4-KX9" />,
    );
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
    expect(engine.leave).toHaveBeenCalledWith(memberClipboard().clipboard.id);
    expect(engine.leave.mock.invocationCallOrder[0]).toBeLessThan(
      engine.joinByCode.mock.invocationCallOrder[0] ?? 0,
    );
  });

  test('Cancel there joins nothing, and Receive still has the code', async () => {
    const { engine, user } = renderStart(
      { limits: limitsOf(1), clipboards: [memberClipboard()] },
      <OpensLink code="7Q4-KX9" />,
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.joinByCode).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Receive' }));
    expect(codeField()).toHaveValue('7Q4-KX9');
  });

  test('the code of the clipboard this tab is in joins without asking', async () => {
    const { engine } = renderStart(
      { limits: limitsOf(1), clipboards: [ownerClipboard()] },
      <OpensLink code="7Q4-KX9" />,
    );
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenCalledWith('7Q4-KX9'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.close).not.toHaveBeenCalled();
  });

  test('a link opened during a join shows its code, and joins once that join ends', async () => {
    const { engine, user } = renderStart({}, <OpensLinkLater code="m2p8rt" />);
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
    expect(codeField()).toHaveValue('M2P-8RT');
    expect(engine.joinByCode).toHaveBeenCalledTimes(1);

    await act(async () => joined.resolve('clipboard-7q4kx9'));
    await waitFor(() =>
      expect(engine.joinByCode).toHaveBeenLastCalledWith('M2P-8RT'),
    );
    expect(engine.joinByCode).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(codeField()).toHaveValue(''));
  });

  test('the same code again during its join asks once', async () => {
    const { engine, user } = renderStart({}, <OpensLinkLater code="7q4kx9" />);
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    fireEvent.click(screen.getByRole('button', { name: 'Open link' }));
    await act(async () => joined.resolve('clipboard-7q4kx9'));
    await waitFor(() => expect(codeField()).toHaveValue(''));
    expect(engine.joinByCode).toHaveBeenCalledTimes(1);
  });

  test('of several links opened during a join, the last one joins', async () => {
    const { engine, user } = renderStart(
      {},
      <>
        <OpensLinkLater code="m2p8rt" />
        <OpensLinkLater code="abc000" />
      </>,
    );
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    await user.type(codeField(), '7Q4-KX9');
    await user.click(joinButton());
    const [first, last] = screen.getAllByRole('button', { name: 'Open link' });
    fireEvent.click(first!);
    fireEvent.click(last!);
    await act(async () => joined.resolve('clipboard-7q4kx9'));
    await waitFor(() => expect(engine.joinByCode).toHaveBeenCalledTimes(2));
    expect(engine.joinByCode).toHaveBeenLastCalledWith('ABC-000');
  });
});
