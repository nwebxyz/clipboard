/*
 * The engine's contract: what it takes, the state it shows and the actions it
 * offers. Every later task and the UI build on these types.
 */
import type { Interceptor, Transport } from '@connectrpc/connect';
import type {
  Clipboard,
  Device,
  DeviceInfo,
  Event_Limits,
  Item,
  ItemHeader,
  Member,
  NearbyDevice,
} from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import type { Clock } from './clock.js';
import type { DeviceStore } from './identity.js';
import type { Login, LoginUser } from './login.js';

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
  makeName(): string;
}

export interface EngineState {
  connection: 'connecting' | 'open' | 'reconnecting' | 'stopped';
  blocked: boolean;
  createDisabled: boolean;
  self: { deviceId: string; name: string; info: DeviceInfo };
  user: LoginUser | null;
  loginAvailable: boolean;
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
}

export interface MemberView {
  member: Member;
  checkCode?: string;
  needsClick: boolean;
  awaitingLetIn: boolean;
  newDevice: boolean;
  warning?: 'key-mismatch' | 'not-approved' | 'key-changed';
}

export interface JoinView {
  phase:
    | 'committing'
    | 'waiting-answer'
    | 'revealed'
    | 'joined'
    | 'ended'
    | 'needs-click';
  checkCode?: string;
  trustOwnerPrompt?: { deviceId: string; name: string };
  warning?: 'key-changed';
  error?:
    | 'closed'
    | 'full'
    | 'not-found'
    | 'clipboard-limit'
    | 'owner-inactive'
    | 'other-tab'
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
    failed?: 'too-large' | 'item-limit' | 'owner-gone' | 'network';
  };
  download?: { received: number; total: number };
  secret?: string;
}

export type NewItem =
  | { kind: 'file' | 'image'; file: File }
  | { kind: 'text' | 'secret'; text: string };

export type DownloadSink =
  { kind: 'memory' } | { kind: 'writable'; stream: WritableStream<Uint8Array> };

export interface Engine {
  getState(): EngineState;
  subscribe(fn: () => void): () => void;
  start(): Promise<void>;
  stop(): void;
  setVisible(visible: boolean): void;
  startClipboard(items: NewItem[]): Promise<string>;
  addItems(clipboardId: string, items: NewItem[]): Promise<void>;
  extend(id: string): Promise<void>;
  newCode(id: string): Promise<void>;
  close(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  leaveAllOnUnload(): void;
  joinByCode(input: string): Promise<string>;
  approve(id: string, memberId: string): Promise<void>;
  reject(id: string, memberId: string): Promise<void>;
  letIn(id: string, memberId: string): Promise<void>;
  showCheckCode(id: string, memberId?: string): Promise<void>;
  removeMember(id: string, memberId: string): Promise<void>;
  invite(deviceId: string, clipboardId: string | 'new'): Promise<void>;
  cancelInvite(id: string, memberId: string): Promise<void>;
  acceptInvite(id: string): Promise<void>;
  declineInvite(id: string): Promise<void>;
  cancelJoin(id: string): Promise<void>;
  trustAndAccept(id: string, memberId: string): Promise<void>;
  trustOwner(id: string): Promise<void>;
  cancelItem(itemId: string): Promise<void>;
  deleteItem(itemId: string): Promise<void>;
  download(itemId: string, sink: DownloadSink): Promise<Blob | void>;
  revealSecret(itemId: string): Promise<string>;
  renameDevice(deviceId: string, name: string): Promise<void>;
  removeDevice(deviceId: string): Promise<void>;
  login(): Promise<void>;
  logout(): Promise<void>;
}
