import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect';
import {
  AuthDeviceService,
  type Clipboard,
  type Device,
  type Event_Limits,
  type Item,
  type Member,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import type { Clock } from '../../client/clock.js';
import type { LoginUser } from '../../client/login.js';
import { guard } from './callers.js';
import { clipboardService } from './clipboards.js';
import { defaultOptions } from './limits.js';
import { deviceService } from './presence.js';
import { createState, newId } from './state.js';
import { closeStream, streamService } from './stream.js';

/*
 * The mock API: the ConnectRPC services, run inside the tab through Connect's
 * in-memory router (`createRouterTransport(server.register)`). Only tests
 * and the mock entry reach it. RPCs that later tasks build answer
 * `unimplemented` until then.
 */

export interface MockServerOptions {
  clock: Clock;
  idleTtlMs: number;
  lifetimeMs: number;
  partSize: number;
  // defaults: the suggested hosted values in docs/configuration.md
  limits: Record<'anonymous' | 'free' | 'paid', Event_Limits>;
  blocked?: boolean;
  createDisabled?: boolean;
}

/** A stream as the server sees it, for tests. */
export interface MockStreamInfo {
  id: string;
  deviceId: string;
  ip: string;
  previousStreamId: string | undefined;
  /** The clipboards it owns or holds an entry in. */
  clipboardIds: string[];
}

export interface MockServer {
  register(router: ConnectRouter): void;
  storageFetch: typeof fetch; // Task 7
  users: { add(u: LoginUser): string /* token */ };
  on(
    event: 'clipboard',
    fn: (c: Clipboard /* the owner's view */) => void,
  ): () => void; // for the script
  on(event: 'item', fn: (i: Item) => void): () => void;
  debug: {
    calls(method: string): number;
    dropStream(streamId: string): void;
    pauseHeartbeats(paused: boolean): void;
    /** Holds every stream's events back while true; they flow, in order, once false. */
    holdEvents(held: boolean): void;
    /** The open streams, of one device when `deviceId` is given. */
    streams(deviceId?: string): MockStreamInfo[];
    patchMember(
      clipboardId: string,
      memberId: string,
      patch: Partial<Member>,
    ): void; // dishonest server
    patchOwnerKey(
      clipboardId: string,
      forDeviceId: string,
      key: Uint8Array,
    ): void; // dishonest server
    patchDevice(deviceId: string, patch: Partial<Device>): void;
    failNextPartUploads(n: number): void; // Task 7
  };
}

function notImplemented(): never {
  throw new Error('not implemented');
}

export function createMockServer(
  opts: Partial<MockServerOptions> & { clock: Clock },
): MockServer {
  const given = Object.fromEntries(
    Object.entries(opts).filter(([, v]) => v !== undefined),
  ) as Partial<MockServerOptions> & { clock: Clock };
  const state = createState({ ...defaultOptions(), ...given });
  const options = { interceptors: [guard(state)] };

  return {
    register(router) {
      router.service(PublicStreamService, streamService(state), options);
      router.service(PublicDeviceService, deviceService(state), options);
      router.service(PublicClipboardService, clipboardService(state), options);
      router.service(PublicItemService, {}, options);
      router.service(AuthDeviceService, {}, options);
    },
    storageFetch: () =>
      Promise.reject(new ConnectError('not implemented', Code.Unimplemented)),
    users: {
      add(u) {
        const token = newId();
        state.users.set(token, u);
        return token;
      },
    },
    on(
      event: 'clipboard' | 'item',
      fn: ((c: Clipboard) => void) | ((i: Item) => void),
    ) {
      const set = state.listeners[event] as Set<typeof fn>;
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    debug: {
      calls: (method) => state.calls.get(method) ?? 0,
      dropStream(streamId) {
        const stream = state.streams.get(streamId);
        if (stream === undefined) return;
        closeStream(
          state,
          stream,
          new ConnectError('The stream dropped.', Code.Unavailable),
        );
      },
      pauseHeartbeats(paused) {
        state.heartbeatsPaused = paused;
      },
      holdEvents(held) {
        state.eventsHeld = held;
        if (!held) for (const s of state.streams.values()) s.queue.notify();
      },
      streams: (deviceId) =>
        [...state.streams.values()]
          .filter((s) => deviceId === undefined || s.deviceId === deviceId)
          .map((s) => ({
            id: s.id,
            deviceId: s.deviceId,
            ip: s.ip,
            previousStreamId: s.previousStreamId,
            clipboardIds: [...s.clipboardIds],
          })),
      patchMember: notImplemented, // Task 5
      patchOwnerKey: notImplemented, // Task 5
      patchDevice: notImplemented, // Task 8
      failNextPartUploads: notImplemented, // Task 7
    },
  };
}
