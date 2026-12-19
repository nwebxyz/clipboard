import { create } from '@bufbuild/protobuf';
import { createRouterTransport, type Interceptor } from '@connectrpc/connect';
import { expect, vi } from 'vitest';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import { uniqueFruitName } from '@clipboard/protocol';
import type { Clock } from '../../client/clock';
import { createEngine } from '../../client/engine';
import { heartbeatMs } from '../../client/presenceTtl';
import {
  createMemoryDeviceStore,
  type DeviceStore,
} from '../../client/identity';
import {
  createAnonymousLogin,
  type Login,
  type LoginUser,
} from '../../client/login';
import { createTestClock, type TestClock } from '../../client/testing/clock';
import type { Engine, EngineDeps } from '../../client/types';
import { DEFAULT_IP, IP_HEADER } from '../server/callers';
import {
  createMockServer,
  type MockServer,
  type MockServerOptions,
} from '../server/index';
import { createMockLogin, MOCK_LOGIN_DELAY_MS, SAM } from '../user';

export type { MockServerOptions };
export { DEFAULT_IP, MOCK_LOGIN_DELAY_MS, SAM };

/*
 * A mock server, a test clock, and as many devices as a test needs: each a
 * real engine with its own identity, talking to the server through Connect's
 * in-memory router with the engine's own interceptors.
 */

/** A test device's preview maker unless it's given one: no image decodes. */
const noPreview: EngineDeps['imagePreview'] = async () => undefined;

export interface TestWorld {
  server: MockServer;
  clock: TestClock;
  /** What went through the keepalive transports, by proto method name. */
  keepalive: { transports: number; calls: string[] };
  /**
   * A started engine (unless `start: false`), on a fresh memory store unless
   * one is given.
   */
  device(o: DeviceOptions): Promise<Engine>;
}

export interface DeviceOptions {
  name: string;
  /**
   * Names a new device: the first run's and each new one after. Left out,
   * every new device is named `name`.
   */
  makeName?: () => string;
  /**
   * The name a new device takes when the one it drew is taken. Left out,
   * the app's own (uniqueFruitName).
   */
  uniqueName?: EngineDeps['uniqueName'];
  /**
   * The mock login (`createMockLogin`), logged in as this user, or logged out
   * but able to log in when null. Left out, login is off for the device.
   */
  user?: LoginUser | null;
  /**
   * A login of the test's own (the Firebase one over a fake SDK, say), in
   * place of the mock's: `user` is then ignored.
   */
  login?: Login;
  /** Wraps the device's login, as a test's stand-in for a failing provider. */
  wrapLogin?: (login: Login) => Login;
  ip?: string;
  store?: DeviceStore;
  /**
   * Sits between the device's calls (not its keepalive ones) and the server,
   * like the network: it may hold, drop or replay a call or its response.
   */
  intercept?: Interceptor;
  /** The engine's clock: the world's unless given (a test may watch its timers). */
  clock?: Clock;
  /** Sits between the device and the mock storage, like the network. */
  wrapFetch?: (storage: typeof fetch) => typeof fetch;
  /** The device's image preview maker: none can be made unless given. */
  imagePreview?: EngineDeps['imagePreview'];
  /** False: the engine isn't started; the test starts it. */
  start?: boolean;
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
      fetch: o.wrapFetch?.(server.storageFetch) ?? server.storageFetch,
      imagePreview: o.imagePreview ?? noPreview,
      login: (o.wrapLogin ?? ((l) => l))(
        o.login ??
          (o.user === undefined
            ? createAnonymousLogin()
            : createMockLogin(server, o.user, clock)),
      ),
      store: o.store ?? createMemoryDeviceStore(),
      clock: o.clock ?? clock,
      deviceInfo: (name) =>
        create(DeviceInfoSchema, {
          name,
          type: DeviceInfo_Type.DESKTOP,
          os: DeviceInfo_Os.MACOS,
          client: DeviceInfo_Client.CHROME,
        }),
      makeName: o.makeName ?? (() => o.name),
      uniqueName: o.uniqueName ?? uniqueFruitName,
    });
    if (o.start !== false) {
      await engine.start();
    }
    return engine;
  }

  return { server, clock, keepalive, device };
}

/** How far `reconnected` moves the clock at a time. */
const STEP_MS = 250;

/**
 * Lets `engine`'s open stream stay open one heartbeat interval: one that
 * ends after that is reopened at once, a younger one only after the
 * back-off step (docs/clipboards.md, "Reconnecting").
 */
export async function streamLasts(
  world: TestWorld,
  engine: Engine,
): Promise<void> {
  await world.clock.advance(heartbeatMs(engine.getState().limits));
}

/**
 * Resolves once `engine` is open again on a stream that took `oldStreamId`
 * over, moving the clock on meanwhile: after a drop, it reconnects at once,
 * or after the back-off step when the stream was younger than a heartbeat
 * interval.
 */
export async function reconnected(
  world: TestWorld,
  engine: Engine,
  oldStreamId: string,
): Promise<void> {
  await vi.waitFor(
    async () => {
      const deviceId = engine.getState().self.deviceId;
      const streams = world.server.debug.streams(deviceId);
      const open = engine.getState().connection === 'open';
      if (!open || !streams.some((s) => s.previousStreamId === oldStreamId)) {
        await world.clock.advance(STEP_MS);
      }
      expect(streams.map((s) => s.previousStreamId)).toContain(oldStreamId);
      expect(open).toBe(true);
    },
    { interval: 2 },
  );
}
