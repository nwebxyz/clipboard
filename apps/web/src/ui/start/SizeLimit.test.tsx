// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import { MiB } from '@clipboard/config';
import { Event_LimitsSchema, Tier } from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LoginError } from '../../client/login';
import { type EngineState, StartError } from '../../client/types';
import { deferred, renderStart, transferOf } from '../testing/renderStart';

/*
 * How large a file may be: the line in the drop zone, and what a start with
 * only larger ones says, up to the login that sends them.
 */

const SAM = { id: 'user-sam', name: 'Sam', tier: Tier.FREE };

/** The stream's limits in MB: what this caller may send, and once logged in. */
const limitsOf = (max?: number, loginMax?: number) =>
  create(Event_LimitsSchema, {
    ...(max === undefined ? {} : { maxItemSize: BigInt(max * MiB) }),
    ...(loginMax === undefined
      ? {}
      : { loginMaxItemSize: BigInt(loginMax * MiB) }),
  });

/** A file that says it's `mb` MB, without holding as much. */
function fileOf(name: string, mb: number): File {
  const file = new File(['%PDF'], name);
  Object.defineProperty(file, 'size', { value: Math.round(mb * MiB) });
  return file;
}

const LOGGED_OUT: Partial<EngineState> = {
  loginAvailable: true,
  limits: limitsOf(10, 100),
};

const line = () => document.querySelector('.drop .size-limit');
const drop = (...files: File[]) =>
  fireEvent.drop(document.body, { dataTransfer: transferOf(files) });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the size limit in the drop zone', () => {
  test.each<[string, Partial<EngineState>, string]>([
    [
      'logged out: what a login allows too',
      LOGGED_OUT,
      'Up to 10 MB per file, or 100 MB with a free login',
    ],
    [
      'logged in: only what this account may send',
      { loginAvailable: true, user: SAM, limits: limitsOf(100) },
      'Up to 100 MB per file',
    ],
    [
      'a login allows no more: no login',
      { loginAvailable: true, limits: limitsOf(10 * 1024) },
      'Up to 10 GB per file',
    ],
    [
      'this page has no login: no login',
      { loginAvailable: false, limits: limitsOf(10, 100) },
      'Up to 10 MB per file',
    ],
  ])('%s', (_, state, words) => {
    renderStart(state);
    expect(line()?.textContent).toBe(words);
  });

  test('keeps its line, empty, until the stream brings the limits', () => {
    const { engine } = renderStart({ loginAvailable: true });
    expect(line()).toBeInTheDocument();
    expect(line()).toBeEmptyDOMElement();
    act(() => engine.set({ limits: limitsOf(10, 100) }));
    expect(line()).toHaveTextContent('Up to 10 MB per file');
  });

  test('no line when the size is unlimited', () => {
    renderStart({ limits: limitsOf() });
    expect(line()).toBeNull();
  });

  test('"free login" logs in; given up on, nothing is said', async () => {
    const { engine, user } = renderStart(LOGGED_OUT);
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    await user.click(screen.getByRole('button', { name: 'free login' }));
    expect(engine.login).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a start with only files that are too large', () => {
  test.each<[string, Partial<EngineState>, File[], string, string | null]>([
    [
      'a login would send it',
      LOGGED_OUT,
      [fileOf('holiday.mp4', 11)],
      'holiday.mp4 is 11 MB. Without a login, files can be up to 10 MB.',
      'Log in to send it',
    ],
    [
      'a login would send some of them',
      LOGGED_OUT,
      [fileOf('a.mp4', 11), fileOf('b.mp4', 12), fileOf('c.mp4', 300)],
      'All 3 files are too big. Without a login, files can be up to 10 MB.',
      'Log in to send them',
    ],
    [
      'too large with a login too',
      LOGGED_OUT,
      [fileOf('a.mp4', 300), fileOf('b.mp4', 300)],
      'Both files are too big. Files can be up to 10 MB, or 100 MB with a free login.',
      null,
    ],
    [
      'logged in',
      { loginAvailable: true, user: SAM, limits: limitsOf(100) },
      [fileOf('holiday.mp4', 300)],
      'holiday.mp4 is 300 MB. Files can be up to 100 MB.',
      null,
    ],
    [
      'login off, a little over the limit',
      { limits: limitsOf(10) },
      [fileOf('holiday.mp4', 10.1)],
      'holiday.mp4 is just over 10 MB. Files can be up to 10 MB.',
      null,
    ],
  ])('%s', async (_, state, files, words, button) => {
    const { engine } = renderStart(state);
    drop(...files);
    const notice = await screen.findByRole('alert');
    expect(notice.firstElementChild).toHaveTextContent(words);
    const logIn = screen.queryByRole('button', { name: /^Log in to send/ });
    expect(logIn?.textContent ?? null).toBe(button);
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('refused by the engine, whose limits came while it started: the same', async () => {
    const { engine } = renderStart({ loginAvailable: true });
    engine.startClipboard.mockImplementationOnce(async () => {
      engine.set({ limits: limitsOf(10, 100) });
      throw new StartError('too-large');
    });
    drop(fileOf('holiday.mp4', 11));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'holiday.mp4 is 11 MB.',
    );
  });

  test('Log in to send it: sends it once the new limits are here, not before', async () => {
    const { engine, user } = renderStart(LOGGED_OUT);
    const login = deferred();
    engine.login.mockReturnValueOnce(login.promise);
    const file = fileOf('holiday.mp4', 11);
    drop(file);
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Log in to send it' }));
    await act(async () => {
      engine.set({ user: SAM });
      login.resolve();
    });
    const button = screen.getByRole('button', { name: 'Log in to send it' });
    expect(button).toBeDisabled();
    expect(engine.startClipboard).not.toHaveBeenCalled();
    act(() => engine.set({ limits: limitsOf(100) }));
    await waitFor(() =>
      expect(engine.startClipboard).toHaveBeenCalledExactlyOnceWith([
        { kind: 'file', file },
      ]),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a login given up on keeps the notice, to try again', async () => {
    const { engine, user } = renderStart(LOGGED_OUT);
    engine.login.mockRejectedValueOnce(new LoginError('cancelled'));
    drop(fileOf('holiday.mp4', 11));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Log in to send it' }));
    expect(
      screen.getByRole('button', { name: 'Log in to send it' }),
    ).toBeEnabled();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('a login elsewhere on the page that lets it through takes the notice away', async () => {
    const { engine } = renderStart(LOGGED_OUT);
    drop(fileOf('holiday.mp4', 11));
    await screen.findByRole('alert');
    act(() => engine.set({ user: SAM, limits: limitsOf(100) }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(engine.startClipboard).not.toHaveBeenCalled();
  });

  test('the next start takes the notice away', async () => {
    const { engine } = renderStart(LOGGED_OUT);
    drop(fileOf('holiday.mp4', 11));
    await screen.findByRole('alert');
    drop(fileOf('report.pdf', 1));
    await waitFor(() => expect(engine.startClipboard).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a text too large, in its pop-up: an account when that would send it', async () => {
    const { user } = renderStart({
      loginAvailable: true,
      limits: create(Event_LimitsSchema, {
        maxItemSize: 20n,
        loginMaxItemSize: 1000n,
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Text' }));
    await user.type(
      screen.getByRole('textbox', { name: /text/i }),
      'A long text',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText('Files over 20 B need an account'),
    ).toBeVisible();
  });
});
