// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Clipboard_Viewer } from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { EngineState } from '../../client/types.js';
import {
  memberClipboard,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../testing/fixtures.js';
import {
  deferred,
  limitsOf,
  renderStart,
  transferOf,
} from '../testing/renderStart.js';

/*
 * A start or a join on its way isn't in the engine's state until its call
 * returns: it counts toward the limit meanwhile, so nothing slips past the
 * pop-up in that time.
 */

afterEach(cleanup);

const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
const TITLE = "You're already in a clipboard";

const anonymous = (clipboards: EngineState['clipboards'] = []) => ({
  limits: limitsOf(1),
  loginAvailable: true,
  clipboards,
});
const dropFile = () =>
  fireEvent.drop(document.body, { dataTransfer: transferOf([pdf]) });
const popUp = () => screen.findByRole('dialog', { name: TITLE });
const codeField = () =>
  screen.getByRole('textbox', { name: 'Clipboard code', hidden: true });

/** The card of a code join this tab is still asking for. */
const asking = () =>
  memberClipboard({
    role: 'none',
    clipboard: {
      id: 'clipboard-m2p8rt',
      code: 'M2P8RT',
      viewer: Clipboard_Viewer.NONE,
      members: [],
    },
    join: { phase: 'committing', how: 'code' },
  });

describe('a start or join on its way counts', () => {
  test('a drop during a join asks once the join shows, and starts nothing before', async () => {
    const { engine, user } = renderStart(anonymous());
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    await user.type(codeField(), 'M2P-8RT');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(engine.joinByCode).toHaveBeenCalledTimes(1);

    dropFile();
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.startClipboard).not.toHaveBeenCalled();

    await act(async () => {
      engine.set({ clipboards: [asking()] });
      joined.resolve('clipboard-m2p8rt');
    });
    const dialog = await popUp();
    expect(
      within(dialog).getByRole('button', {
        name: 'Leave M2P-8RT and continue',
      }),
    ).toBeVisible();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a join that failed leaves room: the drop then starts', async () => {
    const { engine, user } = renderStart(anonymous());
    const joined = deferred<string>();
    engine.joinByCode.mockReturnValueOnce(joined.promise);
    await user.type(codeField(), 'M2P-8RT');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    dropFile();
    await act(async () => joined.reject(new Error('offline')));
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('Join during a start asks once the new clipboard shows', async () => {
    const { engine, user } = renderStart(anonymous());
    const started = deferred<string>();
    engine.startClipboard.mockReturnValueOnce(started.promise);
    dropFile();
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
    await user.type(codeField(), 'M2P-8RT');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.joinByCode).not.toHaveBeenCalled();

    await act(async () => {
      engine.set({ clipboards: [ownerClipboard()] });
      started.resolve(OWNER_CLIPBOARD_ID);
    });
    const dialog = await popUp();
    expect(
      within(dialog).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    ).toBeVisible();
    expect(engine.joinByCode).not.toHaveBeenCalled();
  });
});

describe('leaving to make room', () => {
  test('the start waits for a close still on its way', async () => {
    const { engine, user } = renderStart(anonymous([ownerClipboard()]));
    const closed = deferred();
    engine.close.mockReturnValueOnce(closed.promise);
    dropFile();
    const dialog = await popUp();
    const close = within(dialog).getByRole('button', {
      name: 'Close 7Q4-KX9 and continue',
    });
    await user.click(close);
    expect(engine.close).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
    expect(close).toBeDisabled();
    expect(engine.startClipboard).not.toHaveBeenCalled();

    await act(async () => closed.resolve());
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
  });

  test('after a leave it checks for room again: still none, it asks again', async () => {
    const { engine, user } = renderStart(anonymous([ownerClipboard()]));
    dropFile();
    const first = await popUp();
    // Another one arrived meanwhile (a join that came through).
    act(() =>
      engine.set({ clipboards: [ownerClipboard(), memberClipboard()] }),
    );
    await user.click(
      within(first).getByRole('button', {
        name: 'Close 7Q4-KX9 and continue',
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Leave R8F-2ZD and continue' }),
      ).toBeVisible(),
    );
    expect(engine.close).toHaveBeenCalledWith(OWNER_CLIPBOARD_ID);
    expect(engine.startClipboard).not.toHaveBeenCalled();
    // The one closed isn't offered again, though the state still shows it.
    expect(
      screen.queryByRole('button', { name: 'Close 7Q4-KX9 and continue' }),
    ).toBeNull();

    await user.click(
      screen.getByRole('button', { name: 'Leave R8F-2ZD and continue' }),
    );
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledTimes(1));
  });
});
