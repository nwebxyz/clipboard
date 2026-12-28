// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { File as StreamableFile } from 'node:buffer';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRoot, type Root } from 'react-dom/client';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { createMemoryDeviceStore, type DeviceStore } from './client/identity';
import type { AppConfig } from './config';
import { type PageSetup, startPage } from './startPage';
import { setTabLanguage } from './ui/tabLanguage';

/*
 * The page's start: the app, then the engine's start. What the page asks
 * before the engine has started waits for it; a start that fails leaves the
 * page saying so, and logs nothing.
 */

const START_FAILED =
  "Couldn't start in this browser. Reload the page to try again.";
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const real: AppConfig = {
  api: { kind: 'url', url: 'https://api.example.test' },
  auth: { provider: 'none' },
};
const demo: AppConfig = {
  api: { kind: 'mock' },
  auth: { provider: 'none' },
};

function setup(
  config: AppConfig,
  store: DeviceStore,
): () => Promise<PageSetup> {
  return async () => ({
    config,
    page: {
      href: window.location.href,
      search: window.location.search,
      origin: window.location.origin,
      storage: window.localStorage,
      device: { userAgent: DESKTOP_UA },
      deviceStore: () => store,
    },
  });
}

/** A cancelable `beforeunload` on the window; returns the event. */
function beforeUnload(): Event {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

/** Every way the page could log. */
function watchConsole() {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
}

let rootElement: HTMLElement;
let root: Root;
/** Every page a test started: each is stopped after it, once it resolves. */
let pages: Promise<() => void>[] = [];

/** Starts the page in this test's root. */
function start(from: () => Promise<PageSetup>): Promise<() => void> {
  const page = startPage(root, from);
  pages.push(page);
  return page;
}

beforeEach(() => {
  rootElement = document.createElement('div');
  document.body.append(rootElement);
  root = createRoot(rootElement);
  pages = [];
});

afterEach(() => {
  for (const page of pages) {
    void page.then((stop) => stop());
  }
  act(() => root.unmount());
  rootElement.remove();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the link page (/login/email)', () => {
  const withEmail: AppConfig = {
    ...real,
    auth: {
      provider: 'firebase',
      firebase: {
        apiKey: 'key',
        authDomain: 'example.firebaseapp.com',
        projectId: 'example',
        appId: '1:2:web:3',
      },
      providers: ['google'],
      emailLink: true,
    },
  };

  test('built with the email login: finishes the link, and starts no app, engine or stream', async () => {
    vi.stubEnv('BUILT_WITH_LOGIN', 'firebase');
    vi.doMock('./platform/firebaseLogin', () => ({
      finishEmailLink: async () => ({
        state: 'done',
        confirm: async () => 'done',
      }),
    }));
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    window.history.replaceState(
      null,
      '',
      '/login/email?apiKey=key&oobCode=c&mode=signIn',
    );
    const store = createMemoryDeviceStore();
    const load = vi.spyOn(store, 'load');
    await start(setup(withEmail, store));
    expect(
      await screen.findByRole('heading', { name: "You're logged in" }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Drop anything')).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    vi.doUnmock('./platform/firebaseLogin');
  });

  test('without the email login: /login/email is the home page', async () => {
    window.history.replaceState(null, '', '/login/email');
    await start(setup(demo, createMemoryDeviceStore()));
    expect(await screen.findAllByText('Drop anything')).not.toHaveLength(0);
  });
});

describe('a start that fails', () => {
  test("the browser can't keep the device: the page says so, in place of the app, and logs nothing", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const logs = watchConsole();
    const broken: DeviceStore = {
      ...createMemoryDeviceStore(),
      load: () => Promise.reject(new Error('No storage in this browser.')),
    };
    await start(setup(real, broken));
    expect(await screen.findByRole('alert')).toHaveTextContent(START_FAILED);
    expect(screen.queryByText('Drop anything')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    for (const log of logs) {
      expect(log).not.toHaveBeenCalled();
    }
  });

  test("the browser's parts can't be read: the same", async () => {
    const logs = watchConsole();
    await start(() => Promise.reject(new Error('No user agent.')));
    expect(await screen.findByRole('alert')).toHaveTextContent(START_FAILED);
    for (const log of logs) {
      expect(log).not.toHaveBeenCalled();
    }
  });
});

describe('a /#CODE link opened as the page loads', () => {
  test('the app asks before the engine has started: it joins once it has, and the page goes to it', async () => {
    vi.stubEnv('VITE_API_URL', 'mock');
    // jsdom has none.
    const wentTo: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      wentTo.push(this.id);
    };
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });
    window.history.replaceState(null, '', '/?user=anonymous#abc-000');
    // The demo's script makes the device first; the engine's own load waits.
    const memory = createMemoryDeviceStore();
    let loads = 0;
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    const slow: DeviceStore = {
      ...memory,
      async load() {
        if (++loads > 1) {
          await opened;
        }
        return memory.load();
      },
    };
    const started = start(setup(demo, slow));

    // The link is read: Receive has the code, the fragment is gone.
    await waitFor(
      () =>
        expect(
          screen.getByRole<HTMLInputElement>('textbox', {
            name: 'Clipboard code',
            hidden: true,
          }),
        ).toHaveValue('ABC-000'),
      { timeout: 3000 },
    );
    expect(window.location.hash).toBe('');

    open();
    expect(
      await screen.findByText(/Waiting for Papaya to let you in/, undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(wentTo).toEqual(['ABC-000']));

    // The page follows its life until stopped: a reload warns while the
    // join waits, and nothing does once the page and its engine stop.
    const stop = await started;
    expect(beforeUnload().defaultPrevented).toBe(true);
    stop();
    expect(beforeUnload().defaultPrevented).toBe(false);
  }, 10_000);
});

describe('the demo on a busy network', () => {
  test('?network=busy: the page says the network is busy', async () => {
    vi.stubEnv('VITE_API_URL', 'mock');
    window.history.replaceState(null, '', '/?network=busy');
    await start(setup(demo, createMemoryDeviceStore()));
    expect(
      await screen.findByText(
        'This network is busy. Trying again in a moment.',
        undefined,
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
  });
});

describe('another language, picked in the menu', () => {
  afterEach(() => act(async () => setTabLanguage('en')));

  test('an open clipboard, its upload and a half-typed code carry on', async () => {
    window.history.replaceState(null, '', '/?user=anonymous');
    await start(setup(demo, createMemoryDeviceStore()));
    const input = await waitFor(() => {
      const found = document.querySelector('input[type="file"]');
      expect(found).not.toBeNull();
      return found as Element;
    });
    // Node's File: jsdom's can't be read as a stream, as an upload is.
    const file = new StreamableFile([new Uint8Array(3 * 2 ** 20)], 'a.pdf');
    await act(async () =>
      fireEvent.change(input, { target: { files: [file] } }),
    );
    const row = await screen.findByText('a.pdf');
    const card = row.closest('[id]:not([id=""])');
    expect(card).toHaveTextContent(/uploading \d+%/);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Receive' }),
    );
    const field = screen.getByRole('textbox', { name: 'Clipboard code' });
    await userEvent.type(field, '7Q4');

    await userEvent.click(
      screen.getByRole('button', { name: 'Language: English' }),
    );
    await userEvent.click(
      within(screen.getByRole('menu', { name: 'Language' })).getByRole(
        'menuitemradio',
        { name: 'Tiếng Việt' },
      ),
    );
    // The same elements, not new ones in their place.
    await waitFor(() => expect(card).toHaveTextContent(/đang tải lên \d+%/));
    expect(card).toBeInTheDocument();
    expect(field).toBeInTheDocument();
    expect(field).toHaveValue('7Q4');
    await waitFor(() => expect(card).toHaveTextContent(/đã tải lên/i), {
      timeout: 5000,
    });
  }, 10_000);
});
