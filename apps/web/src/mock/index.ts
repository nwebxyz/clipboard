import { type Clock, realClock } from '../client/clock.js';
import type { DeviceStore } from '../client/identity.js';
import type { Engine, EngineDeps } from '../client/types.js';
import { makeImagePreview } from '../platform/imagePreview.js';
import { readMockParams } from './params.js';
import { createScript } from './script.js';
import { createCast, PAGE_IP, routerTransports } from './script/fakes.js';
import { createMockServer } from './server/index.js';
import { createMockLogin, SAM } from './user.js';

/*
 * The mock entry: everything the app needs to run with no backend
 * (`VITE_API_URL=mock`). Only `src/main.tsx` and `src/bootstrap.ts` reach it,
 * by a dynamic `import('./mock/index.js')`, so no other build carries it.
 *
 * The API is the mock server, in the tab; the page's engine talks to it over
 * Connect's in-memory router and stores parts in the mock storage, so nothing
 * leaves the tab. The fake devices are engines of their own (script.ts).
 */

/** The header's chip in the demo; no real build has the text. */
export const DEMO_LABEL = 'Demo · nothing leaves this tab';

export interface MockBackend {
  /** The page's engine dependencies, but for its device info and name. */
  deps: Omit<EngineDeps, 'deviceInfo' | 'makeName'>;
  demoLabel: string;
  /** Hands the page's engine to the script. Call once, with the engine on `deps`. */
  start(engine: Engine): void;
}

/**
 * The mock backend for the page whose URL query is `search` (params.ts),
 * whose device is kept in `store`. Its fake devices are up when it resolves.
 */
export async function createMockBackend(o: {
  search: string;
  store: DeviceStore;
  clock?: Clock;
}): Promise<MockBackend> {
  const params = readMockParams(o.search);
  const clock = o.clock ?? realClock;
  const server = createMockServer({
    clock,
    idleTtlMs: params.idleTtlMs,
    lifetimeMs: params.lifetimeMs,
  });
  const user = params.user === 'sam' ? SAM : null;
  const script = await createScript(createCast(server, clock), {
    pageStore: o.store,
    loggedIn: user !== null,
  });
  // Once the fake devices hold their streams: only new ones are refused.
  if (params.networkBusy) server.debug.setStreamsFull(PAGE_IP, true);
  return {
    deps: {
      makeTransport: routerTransports(server, PAGE_IP),
      fetch: server.storageFetch,
      imagePreview: makeImagePreview,
      login: createMockLogin(server, user, clock),
      store: o.store,
      clock,
    },
    demoLabel: DEMO_LABEL,
    start: (engine) => script.start(engine),
  };
}
