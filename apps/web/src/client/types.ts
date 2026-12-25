/*
 * The engine's contract: what it takes, the state it shows and the actions it
 * offers. Every later task and the UI build on these types.
 */
import type { Interceptor, Transport } from '@connectrpc/connect';
import type {
  Clipboard,
  Clipboard_CloseReason,
  Device,
  DeviceInfo,
  Event_Limits,
  Item,
  ItemHeader,
  Member,
  NearbyDevice,
} from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import type { Clock } from './clock';
import type { DeviceStore } from './identity';
import type { Login, LoginProvider, LoginUser } from './login';

/** Why a code join didn't start (`joinByCode` rejects with one). */
export { JoinError, type JoinErrorReason } from './joining/outcomes';
/** Why the owner tab won't approve (`approve` and the like reject with one). */
export { ApproveError, type ApproveErrorReason } from './joining/outcomes';
/** Why `startClipboard` didn't start one: nothing was sent. */
export { StartError, type StartErrorReason } from './starting';

export interface EngineDeps {
  makeTransport(
    interceptors: Interceptor[],
    opts?: { keepalive?: boolean },
  ): Transport;
  fetch: typeof fetch;
  login: Login;
  store: DeviceStore;
  clock: Clock;
  deviceInfo(name: string): DeviceInfo;
  /** A random name for a new device (randomFruitName). */
  makeName(): string;
  /**
   * The name a new device takes, given the name `makeName` drew and the
   * names of the devices it can see: `drawn` when none of them has it
   * (uniqueFruitName; docs/devices.md, "A new device's name").
   */
  uniqueName(drawn: string, taken: readonly string[]): string;
  /**
   * A small JPEG preview of an image file, of at most `maxBytes`, or
   * undefined when none can be made. Decoding needs the platform
   * (src/platform/imagePreview.ts); it never leaves the item's encrypted
   * header.
   */
  imagePreview(file: File, maxBytes: number): Promise<Uint8Array | undefined>;
}

export interface EngineState {
  /**
   * `busy`: the API refused the stream for too many streams on this IP
   * (StreamError REASON_STREAM_LIMIT); the UI says the network is busy, and
   * the engine keeps trying, backing off.
   */
  connection: 'connecting' | 'open' | 'reconnecting' | 'busy' | 'stopped';
  blocked: boolean;
  createDisabled: boolean;
  self: { deviceId: string; name: string; info: DeviceInfo };
  user: LoginUser | null;
  /**
   * Why this logged-in device stays unregistered: `device-limit` when the
   * API refused CreateDevice for the account's device limit
   * (DeviceError REASON_DEVICE_LIMIT), so the UI says why. Null otherwise,
   * and whenever logged out.
   */
  unregistered: 'device-limit' | null;
  /**
   * The device a logout couldn't remove from the account (DeleteDevice
   * failed): it stays in "My devices" until it's removed from another
   * device, and the UI tells the user. Null until then, and again from the
   * next login.
   */
  notRemoved: { deviceId: string; name: string } | null;
  loginAvailable: boolean;
  /**
   * The ways to log in the UI offers (`Login.providers`), in order. Empty
   * when Log in goes straight to the login's one way, or there's no login.
   */
  loginProviders: readonly LoginProvider[];
  /**
   * Whether the login pop-up offers the email field (`Login.emailLink`):
   * a sign-in link, which logs in on the link page.
   */
  loginEmail: boolean;
  /**
   * A login from outside this tab (another tab, or the email link page) is
   * shown in `user` but not yet followed through: this device registered and
   * its stream taken over with the token. Until then a call would go with the
   * token on the anonymous stream, which the API refuses, so what waits on a
   * login waits for this to clear too.
   */
  followingLogin: boolean;
  /**
   * The API refused this tab's login token (a bare `unauthenticated`,
   * docs/devices.md), though the token was renewed before it went: the UI
   * says so. Cleared when the login changes, or a stream connects again.
   */
  loginRefused: boolean;
  limits: Event_Limits | null;
  nearby: NearbyDevice[];
  myDevices: Device[];
  clipboards: ClipboardState[]; // newest first
}

export interface ClipboardState {
  clipboard: Clipboard; // the latest snapshot for this tab
  role: 'owner' | 'member' | 'other-tab' | 'none';
  items: ItemState[];
  members: MemberView[];
  log: ActivityEntry[];
  idleTtlMs?: number; // owner only, from CreateClipboard
  localOnly: boolean; // started before login: "This device only"
  join?: JoinView; // this tab joining
  /**
   * Owner only: members it let in whose entry has dropped out of
   * `clipboard.members`, with the name they had, so what they sent still
   * says who sent it (docs/items.md, "Who sees what").
   */
  departed?: DepartedMember[];
}

export interface DepartedMember {
  memberId: string;
  name: string;
}

export interface MemberView {
  member: Member;
  checkCode?: string;
  awaitingLetIn: boolean;
  newDevice: boolean;
  warning?: 'key-mismatch' | 'not-approved' | 'key-changed';
}

export interface JoinView extends JoinProgress {
  /**
   * How this tab joins, as it started the join: with the code (link or
   * QR), from an invite, or as one of the account's devices.
   */
  how: 'code' | 'invite' | 'account';
}

/** Where a join is, as the engine keeps it; the state adds how it started. */
export interface JoinProgress {
  /** `ended`: no join runs. It ended, or, with a warning, never started. */
  phase: 'committing' | 'waiting-answer' | 'revealed' | 'joined' | 'ended';
  checkCode?: string;
  warning?: 'key-changed';
  /**
   * `failed`: the request didn't get through (no refusal the card names).
   * `not-let-in`: the clipboard closed while this tab waited for its owner.
   */
  error?:
    | 'closed'
    | 'not-let-in'
    | 'full'
    | 'not-found'
    | 'clipboard-limit'
    | 'owner-inactive'
    | 'other-tab'
    | 'too-many-requests'
    | 'failed'
    | 'rejected'
    | 'declined'
    | 'cancelled';
}

export interface ItemState {
  item: Item;
  header?: ItemHeader;
  mine: boolean;
  readable: boolean;
  upload?: {
    sent: number;
    total: number;
    /**
     * Why it failed. `changed`: the file changed on disk before a part
     * storage lost could go again, and the item was cancelled; the card says
     * "This file changed while it was sending. Send it again." `busy`: the
     * API rate limited CreateItem (a bare resource_exhausted, say past the
     * bytes it lets this network declare); the card says it's busy, and the
     * person sends it again.
     */
    failed?:
      | 'too-large'
      | 'item-limit'
      | 'owner-gone'
      | 'network'
      | 'changed'
      | 'busy';
  };
  download?: { received: number; total: number };
  secret?: string;
}

export type NewItem =
  | { kind: 'file' | 'image'; file: File }
  | { kind: 'text' | 'secret'; text: string };

/**
 * Where a download goes. `memory`: a Blob, once the last chunk opened.
 * `writable`: a file the platform opens, empty, with `open`; a download that
 * drops starts over from the first byte and opens it again, which starts the
 * file over (docs/items.md, "Downloading"). A download that fails aborts the
 * stream it opened, which tells it to throw away what it wrote. `signal`:
 * the user cancels the download.
 */
export type DownloadSink =
  | { kind: 'memory'; signal?: AbortSignal }
  | {
      kind: 'writable';
      open(): Promise<WritableStream<Uint8Array>>;
      signal?: AbortSignal;
    };

/**
 * A clipboard that closed and left the state: its ID and why, nothing of its
 * content. A closed clipboard goes from `clipboards` with every item and
 * header (docs/clipboards.md, "When a clipboard closes"), at once, or once a
 * download still running in it ends, so its card goes. This event is for a
 * UI that wants to say so.
 */
export interface ClosedClipboard {
  id: string;
  reason: Clipboard_CloseReason;
}

export interface Engine {
  getState(): EngineState;
  subscribe(fn: () => void): () => void;
  /**
   * Calls `fn` once for each clipboard that closes, as it leaves the state.
   * One that throws changes nothing for the engine or the other listeners.
   * Returns the unsubscribe function.
   */
  onClosed(fn: (c: ClosedClipboard) => void): () => void;
  /**
   * Loads the device and connects. An action asked before this has made
   * what it needs waits for it, and rejects with start's failure, or when
   * the engine stops first.
   */
  start(): Promise<void>;
  stop(): void;
  setVisible(visible: boolean): void;
  /**
   * Starts a clipboard with `items`; resolves its ID. A `StartError`
   * (`too-large`) when the stream's `max_item_size` is known and every item
   * is over it: no clipboard is made. When only some are, they fail as
   * too-large.
   */
  startClipboard(items: NewItem[]): Promise<string>;
  addItems(clipboardId: string, items: NewItem[]): Promise<void>;
  extend(id: string): Promise<void>;
  newCode(id: string): Promise<void>;
  close(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  leaveAllOnUnload(): void;
  /**
   * Joins with a typed code, link or QR; resolves the clipboard's ID. A
   * `JoinError` when it can't start yet: nothing was sent.
   */
  joinByCode(input: string): Promise<string>;
  approve(id: string, memberId: string): Promise<void>;
  reject(id: string, memberId: string): Promise<void>;
  letIn(id: string, memberId: string): Promise<void>;
  removeMember(id: string, memberId: string): Promise<void>;
  invite(deviceId: string, clipboardId: string | 'new'): Promise<void>;
  cancelInvite(id: string, memberId: string): Promise<void>;
  /**
   * A refusal the card can show (full, owner inactive, clipboard limit) goes
   * there; one because the clipboard closed ends the join as closed.
   */
  acceptInvite(id: string): Promise<void>;
  declineInvite(id: string): Promise<void>;
  cancelJoin(id: string): Promise<void>;
  trustAndAccept(id: string, memberId: string): Promise<void>;
  cancelItem(itemId: string): Promise<void>;
  deleteItem(itemId: string): Promise<void>;
  download(itemId: string, sink: DownloadSink): Promise<Blob | void>;
  revealSecret(itemId: string): Promise<string>;
  renameDevice(deviceId: string, name: string): Promise<void>;
  removeDevice(deviceId: string): Promise<void>;
  /**
   * Logs in with `provider` (one of `loginProviders`; the first when left
   * out) in the login's pop-up. Call it in the click that asked for it: the
   * pop-up opens in the same turn once the engine has started. Rejects with
   * the login's `LoginError` when it didn't log in.
   */
  login(provider?: LoginProvider): Promise<void>;
  /**
   * Emails a sign-in link to `email` (when `loginEmail`). Resolves once it's
   * sent; the login then comes from the link page, as a login in another
   * tab, which the engine follows. Rejects with the login's `LoginError`.
   */
  sendLoginLink(email: string): Promise<void>;
  logout(): Promise<void>;
}
