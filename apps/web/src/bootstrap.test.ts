// @vitest-environment jsdom
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
} from '@clipboard/proto-gen';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { realClock } from './client/clock.js';
import {
  createMemoryDeviceStore,
  type DeviceStore,
} from './client/identity.js';
import { createAnonymousLogin } from './client/login.js';
import type { AppConfig } from './config.js';
import { createFakeEngine } from './ui/testing/fakeEngine.js';
import { memberClipboard, ownerClipboard } from './ui/testing/fixtures.js';

/*
 * The bootstrap: the engine for the configured API (a URL, or the in-tab
 * demo, whose code is loaded only for the demo), and the page's life the
 * engine follows (visibility, a reload or close, the page going away).
 */

/** What the demo's stand-in saw: whether it was loaded, and what it did. */
const demo = {
  imported: vi.fn(),
  created: vi.fn(),
  started: vi.fn(),
};

const notHere = () => {
  throw new Error('Not in this test.');
};

/** A stand-in for the demo's module (`src/mock/index.ts`). */
function demoModule() {
  demo.imported();
  return {
    async createMockBackend(o: { search: string; store: DeviceStore }) {
      demo.created(o);
      return {
        deps: {
          makeTransport: notHere,
          fetch: notHere,
          imagePreview: async () => undefined,
          // The demo simulates login.
          login: { ...createAnonymousLogin(), available: true },
          store: o.store,
          clock: realClock,
        },
        demoLabel: 'A demo, in this tab',
        start: demo.started,
      };
    },
  };
}

const API_URL = 'https://api.example.test';
const ANDROID_PHONE_UA =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

const real = (o: Partial<AppConfig> = {}): AppConfig => ({
  api: { kind: 'url', url: API_URL },
  authProvider: 'none',
  ...o,
});
const mock = (o: Partial<AppConfig> = {}): AppConfig => ({
  api: { kind: 'mock' },
  authProvider: 'none',
  ...o,
});

function page() {
  return {
    search: '?user=anonymous',
    device: { userAgent: ANDROID_PHONE_UA },
    deviceStore: vi.fn((_name: string) => createMemoryDeviceStore()),
  };
}

/**
 * The bootstrap, loaded afresh with the demo's stand-in: the stand-in is
 * loaded only if the bootstrap asks for it.
 */
async function bootstrap() {
  vi.resetModules();
  vi.doMock('./mock/index.js', demoModule);
  return import('./bootstrap.js');
}

beforeEach(() => {
  demo.imported.mockClear();
  demo.created.mockClear();
  demo.started.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('createApp with a real API', () => {
  test('loads no demo code, has no label, and login is off', async () => {
    const { createApp } = await bootstrap();
    const app = await createApp(real(), page());
    expect(demo.imported).not.toHaveBeenCalled();
    expect(app.demoLabel).toBeUndefined();
    expect(app.engine.getState().loginAvailable).toBe(false);
    expect(app.engine.getState().user).toBeNull();
  });

  test("this device's type, OS and browser come from what the browser says", async () => {
    const { createApp } = await bootstrap();
    const { engine } = await createApp(real(), page());
    expect(engine.getState().self.info).toMatchObject({
      type: DeviceInfo_Type.MOBILE,
      os: DeviceInfo_Os.ANDROID,
      client: DeviceInfo_Client.CHROME,
    });
  });

  test('it calls the API at its URL, with the device header', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      () => new Promise<Response>(() => {}),
    );
    vi.stubGlobal('fetch', fetch);
    const { createApp } = await bootstrap();
    const { engine } = await createApp(real(), page());
    void engine.start();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    engine.stop();
    const [input, init] = fetch.mock.calls[0] ?? [];
    expect(String(input).startsWith(`${API_URL}/`)).toBe(true);
    expect(new Headers(init?.headers).get('x-device-secret')).toMatch(
      /^[\w-]+$/,
    );
  });

  test('VITE_AUTH_PROVIDER=firebase: one warning, and still no login', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { createApp } = await bootstrap();
    const { engine } = await createApp(
      real({ authProvider: 'firebase' }),
      page(),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('VITE_AUTH_PROVIDER');
    expect(engine.getState().loginAvailable).toBe(false);
  });

  test('VITE_AUTH_PROVIDER=none: no warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { createApp } = await bootstrap();
    await createApp(real(), page());
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('createApp with the demo', () => {
  // As built for the demo, whatever the developer's own .env says.
  beforeEach(() => vi.stubEnv('VITE_API_URL', 'mock'));

  test("its backend, with the page's query; its label; the engine goes to its script", async () => {
    const { createApp } = await bootstrap();
    const p = page();
    const { engine, demoLabel } = await createApp(mock(), p);
    expect(demo.imported).toHaveBeenCalledTimes(1);
    expect(demo.created).toHaveBeenCalledWith({
      search: '?user=anonymous',
      store: p.deviceStore.mock.results[0]?.value,
    });
    expect(demoLabel).toBe('A demo, in this tab');
    expect(demo.started).toHaveBeenCalledWith(engine);
    // Its simulated login, not the real one.
    expect(engine.getState().loginAvailable).toBe(true);
    expect(engine.getState().self.info.os).toBe(DeviceInfo_Os.ANDROID);
  });

  test('keeps its device apart from a real one', async () => {
    const { createApp } = await bootstrap();
    const forReal = page();
    const forDemo = page();
    await createApp(real(), forReal);
    expect(demo.imported).not.toHaveBeenCalled();
    await createApp(mock(), forDemo);
    expect(demo.imported).toHaveBeenCalledTimes(1);
    expect(forReal.deviceStore).toHaveBeenCalledTimes(1);
    expect(forDemo.deviceStore).toHaveBeenCalledTimes(1);
    expect(forDemo.deviceStore.mock.calls[0]?.[0]).not.toBe(
      forReal.deviceStore.mock.calls[0]?.[0],
    );
  });

  test('VITE_AUTH_PROVIDER=firebase: no warning, its login is simulated', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { createApp } = await bootstrap();
    await createApp(mock({ authProvider: 'firebase' }), page());
    expect(warn).not.toHaveBeenCalled();
  });

  test('in `vite` dev with VITE_API_URL unset: the demo', async () => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubEnv('DEV', true);
    const { createApp } = await bootstrap();
    const { demoLabel } = await createApp(mock(), page());
    expect(demo.imported).toHaveBeenCalledTimes(1);
    expect(demoLabel).toBe('A demo, in this tab');
  });

  test('a build for a real API has no demo to load', async () => {
    vi.stubEnv('VITE_API_URL', '/');
    vi.stubEnv('DEV', false);
    const { createApp } = await bootstrap();
    await expect(createApp(mock(), page())).rejects.toThrow(
      'This build has no demo',
    );
    expect(demo.imported).not.toHaveBeenCalled();
  });
});

/** A cancelable `beforeunload` on `target`; returns the event. */
function beforeUnload(target: EventTarget = window): Event {
  const event = new Event('beforeunload', { cancelable: true });
  target.dispatchEvent(event);
  return event;
}

/**
 * A window with the page's document whose reload is a spy (jsdom's own
 * location can't be changed). Like a browser's, a reload first fires
 * `beforeunload`: `asked` says whether the page asked to stay.
 */
function fakeWindow() {
  const target = new EventTarget();
  const page = { asked: false };
  const reload = vi.fn(() => {
    page.asked = beforeUnload(target).defaultPrevented;
  });
  const win = Object.assign(target, {
    document,
    location: { reload },
  }) as unknown as Window;
  return Object.assign(page, { win, reload });
}

/**
 * A `pagehide` or `pageshow` event: `persisted` when the page goes into, or
 * comes from, the back/forward cache.
 */
function transition(type: 'pagehide' | 'pageshow', persisted: boolean): Event {
  const event = new Event(type);
  Object.defineProperty(event, 'persisted', { value: persisted });
  return event;
}
const pageShow = (persisted: boolean) => transition('pageshow', persisted);

describe('followPage', () => {
  let visibility: DocumentVisibilityState = 'visible';
  beforeEach(() => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility,
    );
  });

  test('tells the engine whether the page is visible: at once, and on each change', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine();
    visibility = 'hidden';
    const stop = followPage(engine, window);
    expect(engine.setVisible).toHaveBeenLastCalledWith(false);
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.setVisible).toHaveBeenLastCalledWith(true);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.setVisible).toHaveBeenLastCalledWith(false);
    stop();
  });

  test('a reload or close while in a clipboard: the browser asks first', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    const stop = followPage(engine, window);
    expect(beforeUnload().defaultPrevented).toBe(true);
    stop();
  });

  test('only a member of a clipboard: the browser asks too', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine({ clipboards: [memberClipboard()] });
    const stop = followPage(engine, window);
    expect(beforeUnload().defaultPrevented).toBe(true);
    stop();
  });

  test('in no clipboard: nothing asks', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine();
    const stop = followPage(engine, window);
    expect(beforeUnload().defaultPrevented).toBe(false);
    stop();
  });

  test('the page going away leaves every clipboard', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    const stop = followPage(engine, window);
    window.dispatchEvent(new Event('pagehide'));
    expect(engine.leaveAllOnUnload).toHaveBeenCalledTimes(1);
    stop();
  });

  test('back from the back/forward cache: it reloads, a fresh page shown at once does not', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    const page = fakeWindow();
    const stop = followPage(engine, page.win);
    page.win.dispatchEvent(pageShow(false));
    expect(page.reload).not.toHaveBeenCalled();
    page.win.dispatchEvent(pageShow(true));
    expect(page.reload).toHaveBeenCalledTimes(1);
    stop();
  });

  test('back from the cache after it left its clipboards: it reloads with no warning', async () => {
    const { followPage } = await bootstrap();
    // The state still lists the clipboards it left as the page went.
    const engine = createFakeEngine({
      clipboards: [ownerClipboard(), memberClipboard()],
    });
    const page = fakeWindow();
    const stop = followPage(engine, page.win);
    expect(beforeUnload(page.win).defaultPrevented).toBe(true);

    page.win.dispatchEvent(transition('pagehide', true));
    expect(engine.leaveAllOnUnload).toHaveBeenCalledTimes(1);
    page.win.dispatchEvent(pageShow(true));
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.asked).toBe(false);
    expect(beforeUnload(page.win).defaultPrevented).toBe(false);
    stop();
  });

  test('once stopped, it follows nothing', async () => {
    const { followPage } = await bootstrap();
    const engine = createFakeEngine({ clipboards: [ownerClipboard()] });
    followPage(engine, window)();
    engine.setVisible.mockClear();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    expect(engine.setVisible).not.toHaveBeenCalled();
    expect(engine.leaveAllOnUnload).not.toHaveBeenCalled();
    expect(beforeUnload().defaultPrevented).toBe(false);
    const page = fakeWindow();
    followPage(engine, page.win)();
    page.win.dispatchEvent(pageShow(true));
    expect(page.reload).not.toHaveBeenCalled();
  });
});
