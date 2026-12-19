import { create } from '@bufbuild/protobuf';
import {
  createClient,
  createRouterTransport,
  type Interceptor,
} from '@connectrpc/connect';
import {
  deviceIdFromSecret,
  generateDeviceSecret,
  generateSigningKeyPair,
  toBase64Url,
} from '@clipboard/crypto';
import {
  AuthDeviceService,
  Device_KeyAlgorithm,
  type DeviceInfo,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import type { TrustedDevice } from '@clipboard/protocol';
import type { Clock } from '../../client/clock';
import { createEngine } from '../../client/engine';
import {
  createMemoryDeviceStore,
  type DeviceStore,
} from '../../client/identity';
import { createAnonymousLogin, type LoginUser } from '../../client/login';
import type { Engine, EngineDeps, EngineState } from '../../client/types';
import { makeImagePreview } from '../../platform/imagePreview';
import { DEFAULT_IP, DEVICE_SECRET_HEADER, IP_HEADER } from '../server/callers';
import type { MockServer } from '../server/index';
import { createMockLogin } from '../user';

/*
 * The script's fake devices and the helpers that drive them. A fake device
 * is the app's own engine on a memory store, talking to the mock server over
 * Connect's in-memory router like the page does, so it does every key
 * exchange for real. The script only clicks for it: approves, accepts,
 * declines, downloads and sends, through the engine's actions. Nothing leaves
 * the tab.
 */

/** The page's network: Kiwi and Plum are on it ("On this network"). */
export const PAGE_IP = DEFAULT_IP;
/** Where Sam's other devices are: they show under "My devices" only. */
export const SAM_IP = '198.51.100.20';
/** Anywhere else: Lychee, Papaya and Papaya's guests. */
export const ELSEWHERE_IP = '192.0.2.50';

/** Every fake device's name, so the page never draws one of them. */
export const CAST_NAMES: readonly string[] = [
  "Sam's iPhone",
  'Work MacBook',
  'Home PC',
  'Kiwi',
  'Plum',
  'Lychee',
  'Papaya',
  'Fig',
  'Guava',
  'Melon',
];

export interface FakeDevice {
  name: string;
  info: Pick<DeviceInfo, 'type' | 'os' | 'client'>;
  ip: string;
  /** Logged in as this user; anonymous when left out. */
  user?: LoginUser;
  /** Its stored device; a fresh one when left out. */
  store?: DeviceStore;
  /** Its storage `fetch`; the mock storage when left out. */
  fetch?: typeof fetch;
}

export interface Cast {
  server: MockServer;
  clock: Clock;
  /** A started fake device. */
  device(o: FakeDevice): Promise<Engine>;
}

/** The engine's transports for a device at `ip`: the in-memory router, with the IP the mock reads. */
export function routerTransports(
  server: MockServer,
  ip: string,
): EngineDeps['makeTransport'] {
  const ipHeader: Interceptor = (next) => (req) => {
    req.header.set(IP_HEADER, ip);
    return next(req);
  };
  // keepalive means nothing in memory.
  return (interceptors) =>
    createRouterTransport(server.register, {
      transport: { interceptors: [...interceptors, ipHeader] },
    });
}

/**
 * Registers a device on `user`'s account as its engine would (CreateDevice,
 * idempotent), without starting it: one that was on the account before.
 */
export async function registerOnAccount(
  server: MockServer,
  user: LoginUser,
  device: {
    secret: Uint8Array;
    signingPublicKey: Uint8Array;
    info: DeviceInfo;
  },
): Promise<void> {
  const token = server.users.add(user);
  const credentials: Interceptor = (next) => (req) => {
    req.header.set(DEVICE_SECRET_HEADER, toBase64Url(device.secret));
    req.header.set('authorization', `Bearer ${token}`);
    return next(req);
  };
  const transport = createRouterTransport(server.register, {
    transport: { interceptors: [credentials] },
  });
  await createClient(AuthDeviceService, transport).createDevice({
    info: device.info,
    signingPublicKey: device.signingPublicKey,
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
  });
}

export function createCast(server: MockServer, clock: Clock): Cast {
  return {
    server,
    clock,
    async device(o) {
      const engine = createEngine({
        makeTransport: routerTransports(server, o.ip),
        fetch: o.fetch ?? server.storageFetch,
        imagePreview: makeImagePreview,
        login:
          o.user === undefined
            ? createAnonymousLogin()
            : createMockLogin(server, o.user, clock),
        store: o.store ?? createMemoryDeviceStore(),
        clock,
        deviceInfo: (name) => create(DeviceInfoSchema, { ...o.info, name }),
        makeName: () => o.name,
        // The script's devices keep the names it gives them.
        uniqueName: (drawn) => drawn,
      });
      await engine.start();
      return engine;
    },
  };
}

/** A new device identity named `name` that trusts `trusts`, not started yet. */
export async function newIdentity(
  name: string,
  trusts: readonly TrustedDevice[] = [],
): Promise<{ store: DeviceStore; trusted: TrustedDevice }> {
  const secret = generateDeviceSecret();
  const signing = await generateSigningKeyPair();
  const deviceId = await deviceIdFromSecret(secret);
  return {
    store: createMemoryDeviceStore({
      secret,
      signing,
      name,
      trusted: [...trusts],
    }),
    trusted: { deviceId, signingPublicKey: signing.publicKey, name },
  };
}

/**
 * Calls `react` with the engine's state now and after its changes, at most
 * once per microtask: never from inside the engine's own update.
 */
export function watch(
  engine: Engine,
  react: (s: EngineState) => void,
): () => void {
  let queued = false;
  const run = () => {
    queued = false;
    react(engine.getState());
  };
  const off = engine.subscribe(() => {
    if (queued) {
      return;
    }
    queued = true;
    queueMicrotask(run);
  });
  run();
  return off;
}

/** Resolves once `ready` holds for the engine's state. */
export function until(
  engine: Engine,
  ready: (s: EngineState) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (ready(engine.getState())) {
      return resolve();
    }
    const off = engine.subscribe(() => {
      if (!ready(engine.getState())) {
        return;
      }
      off();
      resolve();
    });
  });
}

/** True the first time for each key: a fake device acts once on each thing. */
export function firstTime(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) {
    return false;
  }
  seen.add(key);
  return true;
}

/**
 * Runs `task` after `ms` on the mock's clock, at once when `ms` is 0. A fake
 * device's action that fails (the page moved on, say) is let go.
 */
export function after(
  clock: Clock,
  ms: number,
  task: () => Promise<unknown>,
): void {
  const run = () => void task().catch(() => undefined);
  if (ms === 0) {
    run();
  } else {
    clock.setTimeout(run, ms);
  }
}
