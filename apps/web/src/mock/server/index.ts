import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect';
import {
  AuthDeviceService,
  type Clipboard,
  Clipboard_State,
  type Device,
  type Event_Limits,
  EventSchema,
  type Item,
  type Member,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { normalizeCode } from '@clipboard/protocol';
import type { Clock } from '../../client/clock';
import type { LoginUser } from '../../client/login';
import { guard } from './callers';
import { clipboardService } from './clipboards';
import { authDeviceService, patchDevice } from './devices';
import { inviteService } from './invites';
import { itemService } from './items';
import { joiningService } from './joining';
import { publishClipboard } from './lifecycle';
import { defaultOptions } from './limits';
import { deviceService } from './presence';
import {
  createState,
  newId,
  now,
  ownerKeyPatchId,
  type ServerState,
} from './state';
import { closeStream, streamService } from './stream';

/*
 * The mock API: the ConnectRPC services, run inside the tab through Connect's
 * in-memory router (`createRouterTransport(server.register)`), and its object
 * storage, reached through `storageFetch`. Only tests and the mock entry
 * reach it. An RPC it doesn't implement answers `unimplemented`.
 */

export interface MockServerOptions {
  clock: Clock;
  idleTtlMs: number;
  lifetimeMs: number;
  /** PRESENCE_TTL: sent in Limits, and the heartbeat comes after a third of it. */
  presenceTtlMs: number;
  /**
   * The part size CreateItem gives, in place of ITEM_PART_SIZE; larger for
   * an item that would otherwise have more than ITEM_MAX_PARTS parts.
   */
  partSize: number;
  /** The mock storage's delay per 256 KiB transferred, on `clock`. */
  storageDelayMs: number;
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
  /** The engine's `fetch`: the mock storage, which never goes to the network. */
  storageFetch: typeof fetch;
  users: {
    add(u: LoginUser): string /* token */;
    /** The token is refused from now on, as an expired or revoked one. */
    remove(token: string): void;
  };
  on(
    event: 'clipboard',
    fn: (c: Clipboard /* the owner's view */) => void,
  ): () => void; // for the script
  on(event: 'item', fn: (i: Item) => void): () => void;
  debug: {
    calls(method: string): number;
    dropStream(streamId: string): void;
    /** Sends the stream a ping: the mock sends none by itself. */
    ping(streamId: string, number: number): void;
    /**
     * Takes `ip` as holding STREAM_MAX_PER_IP open streams (full) or not: a
     * new stream from it is refused with REASON_STREAM_LIMIT, while those open
     * stay.
     */
    setStreamsFull(ip: string, full: boolean): void;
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
    /** The next `n` part uploads fail (only those of `part`, when given). */
    failNextPartUploads(n: number, part?: number): void;
    /**
     * For the script: LookupClipboard waits for `fn` on a valid code no
     * clipboard has had, then looks again. Only one at a time.
     */
    onUnknownCode(fn: (code: string) => Promise<void>): () => void;
    /** For the script: an open clipboard's code becomes `code`, if no clipboard has had it. */
    assignCode(clipboardId: string, code: string): void;
  };
}

/** Member fields a dishonest server may change on a stored entry. */
const PATCHABLE = [
  'deviceId',
  'publicKey',
  'keyCommitment',
  'ownerNonce',
  'keySignature',
  'status',
  'via',
  'info',
] as const;

/** Gives an open clipboard a code of the script's choosing. Its old code just goes. */
function assignCode(state: ServerState, clipboardId: string, input: string) {
  const code = normalizeCode(input);
  if (code === null) {
    throw new Error('Not a clipboard code.');
  }
  const entry = state.clipboards.get(clipboardId);
  if (entry?.record.state !== Clipboard_State.OPEN) {
    throw new Error('No open clipboard with this ID.');
  }
  if (state.codes.has(code) || state.retiredCodes.has(code)) {
    throw new Error('Another clipboard has had this code.');
  }
  const r = entry.record;
  state.codes.delete(r.code);
  r.code = code;
  r.updatedAt = now(state);
  state.codes.set(code, r.id);
  publishClipboard(state, entry);
}

/** A dishonest server: changes a stored entry, then sends it as usual. */
function patchMember(
  state: ServerState,
  clipboardId: string,
  memberId: string,
  patch: Partial<Member>,
): void {
  const entry = state.clipboards.get(clipboardId);
  const m = entry?.members.find((x) => x.id === memberId);
  if (entry === undefined || m === undefined) {
    throw new Error('No such member entry.');
  }
  for (const key of PATCHABLE) {
    if (key in patch) {
      Object.assign(m, { [key]: patch[key] });
    }
  }
  publishClipboard(state, entry);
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
      router.service(
        PublicClipboardService,
        {
          ...clipboardService(state),
          ...joiningService(state),
          ...inviteService(state),
        },
        options,
      );
      router.service(PublicItemService, itemService(state), options);
      router.service(AuthDeviceService, authDeviceService(state), options);
    },
    storageFetch: (input, init) => state.storage.fetch(input, init),
    users: {
      add(u) {
        const token = newId();
        state.users.set(token, u);
        return token;
      },
      remove(token) {
        state.users.delete(token);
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
        if (stream === undefined) {
          return;
        }
        closeStream(
          state,
          stream,
          new ConnectError('The stream dropped.', Code.Unavailable),
        );
      },
      ping(streamId, number) {
        state.streams
          .get(streamId)
          ?.queue.push(
            create(EventSchema, { event: { case: 'ping', value: { number } } }),
          );
      },
      setStreamsFull(ip, full) {
        if (full) {
          state.fullIps.add(ip);
        } else {
          state.fullIps.delete(ip);
        }
      },
      pauseHeartbeats(paused) {
        state.heartbeatsPaused = paused;
      },
      holdEvents(held) {
        state.eventsHeld = held;
        if (!held) {
          for (const s of state.streams.values()) {
            s.queue.notify();
          }
        }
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
      patchMember: (clipboardId, memberId, patch) =>
        patchMember(state, clipboardId, memberId, patch),
      patchOwnerKey(clipboardId, forDeviceId, key) {
        state.ownerKeyPatches.set(
          ownerKeyPatchId(clipboardId, forDeviceId),
          new Uint8Array(key),
        );
        const entry = state.clipboards.get(clipboardId);
        if (entry !== undefined) {
          publishClipboard(state, entry);
        }
      },
      patchDevice: (deviceId, patch) => patchDevice(state, deviceId, patch),
      failNextPartUploads: (n, part) =>
        state.storage.failNextPartUploads(n, part),
      onUnknownCode(fn) {
        state.unknownCode = fn;
        return () => {
          if (state.unknownCode === fn) {
            state.unknownCode = undefined;
          }
        };
      },
      assignCode: (clipboardId, code) => assignCode(state, clipboardId, code),
    },
  };
}
