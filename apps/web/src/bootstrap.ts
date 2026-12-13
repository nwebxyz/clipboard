import {
  type DeviceInfoInput,
  parseDeviceInfo,
  randomFruitName,
} from '@clipboard/protocol';
import { clipboardsIn } from './client/clipboardsIn.js';
import { realClock } from './client/clock.js';
import { createEngine } from './client/engine.js';
import type { DeviceStore } from './client/identity.js';
import { createAnonymousLogin } from './client/login.js';
import { createHttpTransport } from './client/transport.js';
import type { Engine, EngineDeps } from './client/types.js';
import type { AppConfig } from './config.js';
import { makeImagePreview } from './platform/imagePreview.js';

/*
 * The app's start, as `startPage.tsx` runs it: the engine for the configured API,
 * and the page's life the engine follows. The in-tab demo (`src/mock`) is
 * reached from here only, by a dynamic import that a build for a real API
 * leaves out.
 */

/** What the page gives the app. */
export interface PageEnv {
  /** The page's query (`location.search`): the demo reads its parameters there. */
  search: string;
  /** What the browser says about itself (`platform/deviceInput.ts`). */
  device: DeviceInfoInput;
  /**
   * The device store (IndexedDB in the page): the browser's own, or the one
   * named `name`.
   */
  deviceStore(name?: string): DeviceStore;
}

export interface App {
  engine: Engine;
  /** The header's label, from the demo; never set for a real API. */
  demoLabel?: string;
}

/**
 * Where the demo keeps its device, apart from the browser's own: it writes
 * its fake devices into the trusted list, which a real device's must never
 * hold.
 */
const DEMO_DEVICE_STORE = 'clipboard.now demo';

// Constant messages: nothing from the configuration is echoed back.
const FIREBASE_NOT_YET =
  'VITE_AUTH_PROVIDER=firebase has no effect yet: the web app runs anonymous-only.';
const NO_DEMO = 'This build has no demo: build it with VITE_API_URL=mock.';

/**
 * The engine for `config`'s API, not started. A URL gets the real API over
 * HTTP, this browser's device store and no login (Firebase isn't built yet:
 * `firebase` logs one warning). `mock` gets the in-tab demo, whose module is
 * loaded only then, with its own device store; the demo supplies the
 * header's label.
 */
export async function createApp(
  config: AppConfig,
  page: PageEnv,
): Promise<App> {
  const device: Pick<EngineDeps, 'deviceInfo' | 'makeName'> = {
    deviceInfo: (name) => parseDeviceInfo(page.device, name),
    makeName: () => randomFruitName(),
  };
  if (config.api.kind === 'mock') return createDemo(page, device);

  if (config.authProvider === 'firebase') console.warn(FIREBASE_NOT_YET);
  const { url } = config.api;
  const engine = createEngine({
    makeTransport: (interceptors, opts) =>
      createHttpTransport(url, interceptors, opts),
    // The storage URLs the API signs, with the page's own fetch.
    fetch: (input, init) => globalThis.fetch(input, init),
    login: createAnonymousLogin(),
    store: page.deviceStore(),
    clock: realClock,
    imagePreview: makeImagePreview,
    ...device,
  });
  return { engine };
}

async function createDemo(
  page: PageEnv,
  device: Pick<EngineDeps, 'deviceInfo' | 'makeName'>,
): Promise<App> {
  // Settled by Vite when it builds: for a real API this is false, the
  // import goes with it, and no demo code ships. The build defines the value
  // trimmed, as readConfig reads it (vite.config.ts), so it decides as the
  // page does; empty is unset, the demo in `vite` dev only.
  if (
    import.meta.env.VITE_API_URL === 'mock' ||
    (import.meta.env.DEV && !import.meta.env.VITE_API_URL)
  ) {
    const { createMockBackend } = await import('./mock/index.js');
    const backend = await createMockBackend({
      search: page.search,
      store: page.deviceStore(DEMO_DEVICE_STORE),
    });
    const engine = createEngine({ ...backend.deps, ...device });
    backend.start(engine);
    return { engine, demoLabel: backend.demoLabel };
  }
  throw new Error(NO_DEMO);
}

/**
 * Has the engine follow the page's life (apps/web/CLAUDE.md; docs/clipboards.md,
 * "Gone"): whether the page is visible (invites wait for a visible tab); a
 * warning before a reload or close takes the tab out of the clipboards it's
 * in; and, as the page goes away, leaving them, so the API closes an empty
 * clipboard at once and marks the owner gone in one with members. A page
 * the browser brings back from its back/forward cache left them as it went:
 * it reloads, with no warning, so it shows what it's in. Returns the
 * function that stops it.
 */
export function followPage(engine: Engine, win: Window = window): () => void {
  const { document } = win;
  const onVisibility = () =>
    engine.setVisible(document.visibilityState === 'visible');
  // Once the page has gone (pagehide), it has left every clipboard, though
  // the state still lists them: nothing is left to warn about.
  let left = false;
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (left) return;
    if (clipboardsIn(engine.getState().clipboards).length === 0) return;
    event.preventDefault();
    // Browsers that predate preventDefault() here.
    event.returnValue = true;
  };
  const onPageHide = () => {
    left = true;
    engine.leaveAllOnUnload();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) win.location.reload();
  };

  onVisibility();
  document.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('beforeunload', onBeforeUnload);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('beforeunload', onBeforeUnload);
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('pageshow', onPageShow);
  };
}
