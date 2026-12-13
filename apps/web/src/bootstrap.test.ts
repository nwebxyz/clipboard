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
import { ownerClipboard } from './ui/testing/fixtures.js';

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
});

describe('followPage', () => {
  let visibility: DocumentVisibilityState = 'visible';
  beforeEach(() => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visibility,
    );
  });

  const beforeUnload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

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
  });
});
