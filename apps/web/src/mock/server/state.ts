import { type Timestamp, timestampFromMs } from '@bufbuild/protobuf/wkt';
import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import type {
  Clipboard,
  ClipboardRecord,
  DeviceInfo,
  Item,
  MemberRecord,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login.js';
import type { MockServerOptions } from './index.js';
import type { StreamQueue } from './stream.js';

/*
 * Everything the mock server knows, in plain in-memory maps. The records are
 * the contracts' Redis messages (ClipboardRecord, MemberRecord), as the real
 * API keeps them; what a caller sees is built from them in views.ts.
 */

/** One open Subscribe stream (one tab): the mock's PresenceRecord, with its event queue. */
export interface OpenStream {
  id: string;
  deviceId: string;
  info: DeviceInfo;
  ip: string;
  user: LoginUser | null;
  /** What the tab named as its previous stream when it opened this one. */
  previousStreamId: string | undefined;
  /**
   * The open clipboards this stream owns or holds a pending or joined entry
   * in (PresenceRecord.clipboard_ids): the anonymous clipboard limit.
   */
  clipboardIds: Set<string>;
  queue: StreamQueue;
}

/** A clipboard: its record, its member entries and its close timer. */
export interface ClipboardEntry {
  record: ClipboardRecord;
  members: MemberRecord[];
  closeTimer: number | undefined;
}

export interface ServerState {
  readonly opts: MockServerOptions;
  /** Open streams only: a stream that ends is removed. */
  readonly streams: Map<string, OpenStream>;
  /** Closed clipboards stay, so a reconnecting tab learns how they closed. */
  readonly clipboards: Map<string, ClipboardEntry>;
  /** Codes in use → clipboard ID. */
  readonly codes: Map<string, string>;
  /**
   * Codes New code replaced or whose clipboard closed: "This clipboard has
   * closed". The mock keeps them for good, where the API lets them cool down.
   */
  readonly retiredCodes: Set<string>;
  /**
   * A dishonest server: the owner key one device is shown instead of the real
   * one, by `ownerKeyPatchId(clipboardId, deviceId)`.
   */
  readonly ownerKeyPatches: Map<string, Uint8Array>;
  /**
   * Devices with no open stream → since when (ms), for the invites that end
   * after PRESENCE_TTL offline.
   */
  readonly offlineSince: Map<string, number>;
  /** Login tokens → users. */
  readonly users: Map<string, LoginUser>;
  /** Calls per proto method name, refused ones included. */
  readonly calls: Map<string, number>;
  heartbeatsPaused: boolean;
  eventsHeld: boolean;
  readonly listeners: {
    clipboard: Set<(c: Clipboard) => void>;
    item: Set<(i: Item) => void>;
  };
}

export function createState(opts: MockServerOptions): ServerState {
  return {
    opts,
    streams: new Map(),
    clipboards: new Map(),
    codes: new Map(),
    retiredCodes: new Set(),
    ownerKeyPatches: new Map(),
    offlineSince: new Map(),
    users: new Map(),
    calls: new Map(),
    heartbeatsPaused: false,
    eventsHeld: false,
    listeners: { clipboard: new Set(), item: new Set() },
  };
}

export function ownerKeyPatchId(clipboardId: string, deviceId: string): string {
  return `${clipboardId}/${deviceId}`;
}

/** A random ID for streams, clipboards and tokens. */
export function newId(): string {
  return toBase32Lower(randomBytes(16));
}

export function nowMs(state: ServerState): number {
  return state.opts.clock.now();
}

export function now(state: ServerState): Timestamp {
  return timestampFromMs(nowMs(state));
}
