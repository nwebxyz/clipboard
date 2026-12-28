import {
  type DeviceInfoInput,
  parseDeviceInfo,
  randomFruitName,
  uniqueFruitName,
} from '@clipboard/protocol';
import { clipboardsIn } from './client/clipboardsIn';
import { realClock } from './client/clock';
import { createEngine } from './client/engine';
import type { DeviceStore } from './client/identity';
import {
  createAnonymousLogin,
  EMAIL_LINK_PATH,
  type EmailLinkFinish,
  type Login,
} from './client/login';
import { createHttpTransport } from './client/transport';
import type { Engine, EngineDeps } from './client/types';
import { type AppConfig, type AuthConfig, authWarning } from './config';
import { currentLanguage } from './i18n';
import type { Message } from './i18n/message';
import { makeImagePreview } from './platform/imagePreview';

/*
 * The app's start, as `startPage.tsx` runs it: the engine for the configured API,
 * and the page's life the engine follows. The in-tab demo (`src/mock`) is
 * reached from here only, by a dynamic import that a build for a real API
 * leaves out; so is the Firebase login (`platform/firebaseLogin.ts`), which a
 * build without login leaves out.
 */

/** What the page gives the app. */
export interface PageEnv {
  /** The page's address (`location.href`): an email's sign-in link, on its page. */
  href: string;
  /** The page's query (`location.search`): the demo reads its parameters there. */
  search: string;
  /** The page's origin (`location.origin`): an email's sign-in link opens there. */
  origin: string;
  /**
   * The page's storage (`localStorage`), where the email login keeps the
   * email a link was sent to. Its calls may throw (storage blocked).
   */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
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
  demoLabel?: Message;
}

/**
 * Where the demo keeps its device, apart from the browser's own: it writes
 * its fake devices into the trusted list, which a real device's must never
 * hold.
 */
const DEMO_DEVICE_STORE = 'clipboard.now demo';

// Constant messages: nothing from the configuration is echoed back.
const NO_DEMO = 'This build has no demo: build it with VITE_API_URL=mock.';
const NO_LOGIN =
  'This build has no login: build it with VITE_AUTH_PROVIDER=firebase and every VITE_FIREBASE_* value.';

/**
 * The engine for `config`'s API, not started. A URL gets the real API over
 * HTTP, this browser's device store and the configured login: Firebase,
 * whose module is loaded only then, or none (login asked for without every
 * value it needs logs one warning). `mock` gets the in-tab demo, whose module
 * is loaded only then, with its own device store and simulated login; the
 * demo supplies the header's label.
 */
export async function createApp(
  config: AppConfig,
  page: PageEnv,
): Promise<App> {
  const device: Pick<EngineDeps, 'deviceInfo' | 'makeName' | 'uniqueName'> = {
    deviceInfo: (name) => parseDeviceInfo(page.device, name),
    makeName: () => randomFruitName(),
    uniqueName: (drawn, taken) => uniqueFruitName(drawn, taken),
  };
  if (config.api.kind === 'mock') {
    return createDemo(page, device);
  }

  const login = await createLogin(config.auth, page);
  const { url } = config.api;
  const engine = createEngine({
    makeTransport: (interceptors, opts) =>
      createHttpTransport(url, interceptors, opts),
    // The storage URLs the API signs, with the page's own fetch.
    fetch: (input, init) => globalThis.fetch(input, init),
    login,
    store: page.deviceStore(),
    clock: realClock,
    imagePreview: makeImagePreview,
    ...device,
  });
  return { engine };
}

/**
 * The login `auth` configures. Firebase's module is loaded only for it, and
 * Firebase has read the login it kept before this resolves.
 */
async function createLogin(
  auth: AuthConfig,
  page: Pick<PageEnv, 'origin' | 'storage'>,
): Promise<Login> {
  if (auth.provider === 'none') {
    const warning = authWarning(auth);
    if (warning !== undefined) {
      console.warn(warning);
    }
    return createAnonymousLogin();
  }
  // Settled by Vite when it builds: the build defines BUILT_WITH_LOGIN as
  // readConfig decides it (vite.config.ts), firebase only with every value,
  // so a build without login has no Firebase code in it.
  if (import.meta.env.BUILT_WITH_LOGIN === 'firebase') {
    const { createFirebaseLogin } = await import('./platform/firebaseLogin');
    return createFirebaseLogin(
      auth.firebase,
      auth.providers,
      currentLanguage,
      auth.emailLink
        ? { origin: page.origin, storage: page.storage }
        : undefined,
    );
  }
  console.warn(NO_LOGIN);
  return createAnonymousLogin();
}

/**
 * The page an email's sign-in link opens (`/login/email`, a trailing slash
 * ignored), or null when `page` is any other page or there's no email login
 * (the demo's, a build without login, or `email` not listed). What it
 * returns finishes the link's login: Firebase's module is loaded only then.
 * The page starts no engine: the tab that asked follows the login by itself.
 */
export function emailLinkPage(
  config: AppConfig,
  page: Pick<PageEnv, 'href' | 'storage'>,
): (() => Promise<EmailLinkFinish>) | null {
  const { auth } = config;
  if (
    config.api.kind === 'mock' ||
    auth.provider !== 'firebase' ||
    !auth.emailLink ||
    new URL(page.href).pathname.replace(/\/+$/, '') !== EMAIL_LINK_PATH
  ) {
    return null;
  }
  // Settled by Vite when it builds, as for the login (createLogin).
  if (import.meta.env.BUILT_WITH_LOGIN === 'firebase') {
    return async () => {
      const { finishEmailLink } = await import('./platform/firebaseLogin');
      return finishEmailLink(auth.firebase, page.href, page.storage);
    };
  }
  return null;
}

async function createDemo(
  page: PageEnv,
  device: Pick<EngineDeps, 'deviceInfo' | 'makeName' | 'uniqueName'>,
): Promise<App> {
  // Settled by Vite when it builds: for a real API this is false, the
  // import goes with it, and no demo code ships. The build defines the value
  // trimmed, as readConfig reads it (vite.config.ts), so it decides as the
  // page does; empty is unset, the demo in `vite` dev only.
  if (
    import.meta.env.VITE_API_URL === 'mock' ||
    (import.meta.env.DEV && !import.meta.env.VITE_API_URL)
  ) {
    const { createMockBackend } = await import('./mock/index');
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
    if (left) {
      return;
    }
    if (clipboardsIn(engine.getState().clipboards).length === 0) {
      return;
    }
    event.preventDefault();
    // Browsers that predate preventDefault() here.
    event.returnValue = true;
  };
  const onPageHide = () => {
    left = true;
    engine.leaveAllOnUnload();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) {
      win.location.reload();
    }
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
