import { type Timestamp, timestampFromMs } from '@bufbuild/protobuf/wkt';
import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import type {
  Clipboard,
  ClipboardRecord,
  DeviceInfo,
  DeviceRecord,
  Item,
  ItemRecord,
  MemberRecord,
} from '@clipboard/proto-gen';
import type { LoginUser } from '../../client/login.js';
import { createMockStorage, type MockStorage } from '../storage.js';
import type { MockServerOptions } from './index.js';
import type { StreamQueue } from './stream.js';

/*
 * Everything the mock server knows, in plain in-memory maps. The records are
 * the contracts' messages (ClipboardRecord, MemberRecord, ItemRecord in Redis,
 * DeviceRecord in MongoDB), as the real API keeps them; what a caller sees is built from them in
 * views.ts and itemViews.ts. The blobs are in the mock storage.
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
  /** Registered (logged-in) devices by ID: the API's MongoDB `devices`. */
  readonly devices: Map<string, DeviceRecord>;
  /**
   * Items that aren't over: UPLOADING or READY. A final one is sent once and
   * goes, and every item goes with its clipboard.
   */
  readonly items: Map<string, ItemRecord>;
  /**
   * The clipboard of every item ever made, ended ones included, so a call
   * on an item of a closed clipboard says the clipboard closed.
   */
  readonly itemClipboards: Map<string, string>;
  /**
   * Items each uploader ever created in a clipboard, ended ones included
   * (CLIPBOARD_MAX_UPLOADED_ITEMS), by `uploaderKey`.
   */
  readonly uploaded: Map<string, number>;
  readonly storage: MockStorage;
  /** Calls per proto method name, refused ones included. */
  readonly calls: Map<string, number>;
  heartbeatsPaused: boolean;
  eventsHeld: boolean;
  /**
   * Public IPs taken as holding STREAM_MAX_PER_IP open streams already: a new
   * stream from one is refused, while those open stay.
   */
  readonly fullIps: Set<string>;
  /**
   * The mock's script, asked about a valid code no clipboard has (in use or
   * retired) before LookupClipboard answers: it may give one the code.
   */
  unknownCode: ((code: string) => Promise<void>) | undefined;
  readonly listeners: {
    clipboard: Set<(c: Clipboard) => void>;
    item: Set<(i: Item) => void>;
  };
}

export function createState(opts: MockServerOptions): ServerState {
  const calls = new Map<string, number>();
  const count = (name: string) => calls.set(name, (calls.get(name) ?? 0) + 1);
  return {
    opts,
    streams: new Map(),
    clipboards: new Map(),
    codes: new Map(),
    retiredCodes: new Set(),
    ownerKeyPatches: new Map(),
    offlineSince: new Map(),
    users: new Map(),
    devices: new Map(),
    items: new Map(),
    itemClipboards: new Map(),
    uploaded: new Map(),
    storage: createMockStorage({
      clock: opts.clock,
      delayMs: opts.storageDelayMs,
      count,
    }),
    calls,
    heartbeatsPaused: false,
    eventsHeld: false,
    fullIps: new Set(),
    unknownCode: undefined,
    listeners: { clipboard: new Set(), item: new Set() },
  };
}

/** Who uploaded, for the item limits: the owner, or one member entry. */
export function uploaderKey(clipboardId: string, memberId?: string): string {
  return `${clipboardId}/${memberId ?? 'owner'}`;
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
