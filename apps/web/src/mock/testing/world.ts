import { create } from '@bufbuild/protobuf';
import { createRouterTransport, type Interceptor } from '@connectrpc/connect';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import type { Clock } from '../../client/clock.js';
import { createEngine } from '../../client/engine.js';
import {
  createMemoryDeviceStore,
  type DeviceStore,
} from '../../client/identity.js';
import {
  createAnonymousLogin,
  type Login,
  type LoginUser,
} from '../../client/login.js';
import { createTestClock, type TestClock } from '../../client/testing/clock.js';
import type { Engine } from '../../client/types.js';
import { DEFAULT_IP, IP_HEADER } from '../server/callers.js';
import {
  createMockServer,
  type MockServer,
  type MockServerOptions,
} from '../server/index.js';

export type { MockServerOptions };

/*
 * A mock server, a test clock, and as many devices as a test needs: each a
 * real engine with its own identity, talking to the server through Connect's
 * in-memory router with the engine's own interceptors.
 */

export interface TestWorld {
  server: MockServer;
  clock: TestClock;
  /** What went through the keepalive transports, by proto method name. */
  keepalive: { transports: number; calls: string[] };
  /** A started engine, on a fresh memory store unless one is given. */
  device(o: DeviceOptions): Promise<Engine>;
}

export interface DeviceOptions {
  name: string;
  user?: LoginUser | null;
  ip?: string;
  store?: DeviceStore;
  /**
   * Sits between the device's calls (not its keepalive ones) and the server,
   * like the network: it may hold, drop or replay a call or its response.
   */
  intercept?: Interceptor;
  /** The engine's clock: the world's unless given (a test may watch its timers). */
  clock?: Clock;
}

/**
 * A login that is always `user`, with a token the server knows. Task 8
 * replaces it with `createMockLogin`.
 */
function fixedLogin(server: MockServer, user: LoginUser): Login {
  const token = server.users.add(user);
  return {
    available: true,
    current: () => user,
    login: () => Promise.resolve(),
    logout: () => Promise.reject(new Error('not implemented')),
    token: () => Promise.resolve(token),
    onChange: () => () => {},
  };
}

export function createTestWorld(
  opts: Partial<MockServerOptions> = {},
): TestWorld {
  const clock = createTestClock();
  const server = createMockServer({ ...opts, clock });
  const keepalive = { transports: 0, calls: [] as string[] };

  const countKeepalive: Interceptor = (next) => (req) => {
    keepalive.calls.push(req.method.name);
    return next(req);
  };

  async function device(o: DeviceOptions): Promise<Engine> {
    const ip = o.ip ?? DEFAULT_IP;
    const ipHeader: Interceptor = (next) => (req) => {
      req.header.set(IP_HEADER, ip);
      return next(req);
    };
    const engine = createEngine({
      makeTransport(interceptors, transportOpts) {
        // keepalive means nothing in memory; the world records the use.
        const extra = [ipHeader];
        if (transportOpts?.keepalive) {
          keepalive.transports++;
          extra.push(countKeepalive);
        } else if (o.intercept) {
          extra.push(o.intercept);
        }
        return createRouterTransport(server.register, {
          transport: { interceptors: [...interceptors, ...extra] },
        });
      },
      fetch: server.storageFetch,
      login: o.user ? fixedLogin(server, o.user) : createAnonymousLogin(),
      store: o.store ?? createMemoryDeviceStore(),
      clock: o.clock ?? clock,
      deviceInfo: (name) =>
        create(DeviceInfoSchema, {
          name,
          type: DeviceInfo_Type.DESKTOP,
          os: DeviceInfo_Os.MACOS,
          client: DeviceInfo_Client.CHROME,
        }),
      makeName: () => o.name,
    });
    await engine.start();
    return engine;
  }

  return { server, clock, keepalive, device };
}
