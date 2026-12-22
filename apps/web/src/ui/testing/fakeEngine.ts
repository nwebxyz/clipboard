import { create } from '@bufbuild/protobuf';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import { type Mock, vi } from 'vitest';
import type { ClosedClipboard, Engine, EngineState } from '../../client/types';

/*
 * A stand-in for the engine in UI tests: it holds a state the test sets, and
 * records the actions the UI calls. Each action is a `vi.fn()` that resolves
 * (to a made-up ID where the engine returns one); a test makes one reject
 * with `mockRejectedValueOnce`.
 */

type Action = Exclude<keyof Engine, 'getState' | 'subscribe' | 'onClosed'>;

export type FakeEngine = Engine & { [K in Action]: Mock<Engine[K]> } & {
  /** Merges `patch` into the state and tells subscribers, as the engine does. */
  set(patch: Partial<EngineState>): void;
  /** Tells `onClosed` listeners that a clipboard closed. */
  emitClosed(closed: ClosedClipboard): void;
};

/** This device, as the mockup shows it: "Mango · macOS · Chrome". */
export const SELF_DEVICE_ID = 'device-mango';

/** The state of an open stream, anonymous, with nothing in it. */
export function emptyState(): EngineState {
  return {
    connection: 'open',
    blocked: false,
    createDisabled: false,
    self: {
      deviceId: SELF_DEVICE_ID,
      name: 'Mango',
      info: create(DeviceInfoSchema, {
        name: 'Mango',
        type: DeviceInfo_Type.DESKTOP,
        os: DeviceInfo_Os.MACOS,
        client: DeviceInfo_Client.CHROME,
      }),
    },
    user: null,
    unregistered: null,
    notRemoved: null,
    loginAvailable: false,
    loginProviders: [],
    loginEmail: false,
    followingLogin: false,
    loginRefused: false,
    limits: null,
    nearby: [],
    myDevices: [],
    clipboards: [],
  };
}

export function createFakeEngine(state: Partial<EngineState> = {}): FakeEngine {
  let current: EngineState = { ...emptyState(), ...state };
  const subscribers = new Set<() => void>();
  const closedListeners = new Set<(c: ClosedClipboard) => void>();
  const done = async () => {};

  return {
    getState: () => current,
    subscribe(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    onClosed(fn) {
      closedListeners.add(fn);
      return () => {
        closedListeners.delete(fn);
      };
    },
    set(patch) {
      current = { ...current, ...patch };
      for (const fn of [...subscribers]) {
        fn();
      }
    },
    emitClosed(closed) {
      for (const fn of [...closedListeners]) {
        fn(closed);
      }
    },

    start: vi.fn<Engine['start']>(done),
    stop: vi.fn<Engine['stop']>(),
    setVisible: vi.fn<Engine['setVisible']>(),
    startClipboard: vi.fn<Engine['startClipboard']>(
      async () => 'clipboard-new',
    ),
    addItems: vi.fn<Engine['addItems']>(done),
    extend: vi.fn<Engine['extend']>(done),
    newCode: vi.fn<Engine['newCode']>(done),
    close: vi.fn<Engine['close']>(done),
    leave: vi.fn<Engine['leave']>(done),
    leaveAllOnUnload: vi.fn<Engine['leaveAllOnUnload']>(),
    joinByCode: vi.fn<Engine['joinByCode']>(async () => 'clipboard-joined'),
    approve: vi.fn<Engine['approve']>(done),
    reject: vi.fn<Engine['reject']>(done),
    letIn: vi.fn<Engine['letIn']>(done),
    removeMember: vi.fn<Engine['removeMember']>(done),
    invite: vi.fn<Engine['invite']>(done),
    cancelInvite: vi.fn<Engine['cancelInvite']>(done),
    acceptInvite: vi.fn<Engine['acceptInvite']>(done),
    declineInvite: vi.fn<Engine['declineInvite']>(done),
    cancelJoin: vi.fn<Engine['cancelJoin']>(done),
    trustAndAccept: vi.fn<Engine['trustAndAccept']>(done),
    cancelItem: vi.fn<Engine['cancelItem']>(done),
    deleteItem: vi.fn<Engine['deleteItem']>(done),
    download: vi.fn<Engine['download']>(async () => undefined),
    revealSecret: vi.fn<Engine['revealSecret']>(async () => ''),
    renameDevice: vi.fn<Engine['renameDevice']>(done),
    removeDevice: vi.fn<Engine['removeDevice']>(done),
    login: vi.fn<Engine['login']>(done),
    sendLoginLink: vi.fn<Engine['sendLoginLink']>(done),
    logout: vi.fn<Engine['logout']>(done),
  };
}
