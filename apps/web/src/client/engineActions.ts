import { ConnectError } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Event_Limits,
} from '@clipboard/proto-gen';
import type { ClipboardActions } from './actions';
import type { Clipboards } from './clipboards';
import type { Devices } from './devices';
import type { Items } from './items/items';
import type { Joiner } from './joining/joiner';
import type { OwnerJoining } from './joining/owner';
import { allTooLarge, StartError } from './starting';
import type { Store } from './store';
import type { Engine, EngineState } from './types';

/*
 * The actions the UI calls, each handed to the part the engine made for it
 * (engine.ts). One called before start has made its part waits for it (a
 * link opened as the page loads, a drop before the device is loaded), and
 * fails with start's failure if start fails.
 */

/** The parts the engine makes on start: undefined before that. */
export interface EngineParts {
  clipboards: Clipboards | undefined;
  items: Items | undefined;
  actions: ClipboardActions | undefined;
  owner: OwnerJoining | undefined;
  joiner: Joiner | undefined;
  devices: Devices | undefined;
}

export type EngineActions = Omit<
  Engine,
  | 'getState'
  | 'subscribe'
  | 'onClosed'
  | 'start'
  | 'stop'
  | 'setVisible'
  | 'sendLoginLink'
>;

function reasonOf(err: unknown): ClipboardError_Reason | undefined {
  return ConnectError.from(err).findDetails(ClipboardErrorSchema)[0]?.reason;
}

export function engineActions(
  parts: () => EngineParts,
  /** Settles once start has made the parts; rejects if it can't. */
  made: () => Promise<void>,
  store: Store<EngineState>,
  /** The trusted list changed: cards and own-device joins again. */
  reconsider: () => void,
  /** The stream's limits for a start: once its first Limits event came. */
  limits: () => Promise<Event_Limits | null>,
): EngineActions {
  /**
   * Runs `fn` with the part `key`: in this same turn once start has made
   * it, as a direct call would; before that, once start makes it.
   */
  function using<K extends keyof EngineParts, R>(
    key: K,
    fn: (part: NonNullable<EngineParts[K]>) => Promise<R>,
  ): Promise<R> {
    const now = parts()[key];
    if (now !== undefined) {
      return fn(now);
    }
    return made().then(() => {
      const later = parts()[key];
      if (later === undefined) {
        throw new Error('The engine has not started.');
      }
      return fn(later);
    });
  }

  return {
    async startClipboard(list) {
      const id = await using('clipboards', async (c) => {
        // Nothing it could send: no clipboard for nothing, checked against
        // the limit the stream brings (starting.ts).
        if (allTooLarge(list, await limits())) {
          throw new StartError('too-large');
        }
        return c.start();
      });
      if (list.length > 0) {
        await using('items', (i) => i.add(id, list));
      }
      return id;
    },
    addItems: async (id, list) => using('items', (i) => i.add(id, list)),
    cancelItem: async (itemId) => using('items', (i) => i.cancel(itemId)),
    deleteItem: async (itemId) => using('items', (i) => i.delete(itemId)),
    download: async (itemId, sink) =>
      using('items', (i) => i.download(itemId, sink)),
    revealSecret: async (itemId) =>
      using('items', (i) => i.revealSecret(itemId)),
    extend: async (id) => using('actions', (a) => a.extend(id)),
    newCode: async (id) => using('actions', (a) => a.newCode(id)),
    close: async (id) => using('actions', (a) => a.close(id)),
    leave: async (id) => using('actions', (a) => a.leave(id)),
    // Before start there's nothing to leave.
    leaveAllOnUnload: () => parts().actions?.leaveAllOnUnload(),

    // Joining with a code.
    joinByCode: async (input) => using('joiner', (j) => j.joinByCode(input)),
    approve: async (id, memberId) =>
      using('owner', (o) => o.approve(id, memberId)),
    reject: async (id, memberId) =>
      using('owner', (o) => o.reject(id, memberId)),
    removeMember: async (id, memberId) =>
      using('owner', (o) => o.removeMember(id, memberId)),
    cancelJoin: async (id) => using('joiner', (j) => j.cancelJoin(id)),

    // Invites on this network.
    async invite(deviceId, clipboardId) {
      const id =
        clipboardId === 'new'
          ? await using('clipboards', (c) => c.start())
          : clipboardId;
      try {
        await using('owner', (o) => o.invite(id, deviceId));
      } catch (err) {
        // Not on this network now: it leaves "On this network".
        if (reasonOf(err) === ClipboardError_Reason.NOT_ON_NETWORK) {
          store.update((s) => ({
            ...s,
            nearby: s.nearby.filter((d) => d.id !== deviceId),
          }));
        }
        throw err;
      }
    },
    letIn: async (id, memberId) => using('owner', (o) => o.letIn(id, memberId)),
    cancelInvite: async (id, memberId) =>
      using('owner', (o) => o.cancelInvite(id, memberId)),
    acceptInvite: async (id) => using('joiner', (j) => j.acceptInvite(id)),
    declineInvite: async (id) => using('joiner', (j) => j.declineInvite(id)),

    // Own devices and login.
    async trustAndAccept(id, memberId) {
      await using('owner', (o) => o.trustAndAccept(id, memberId));
      reconsider();
    },
    renameDevice: async (deviceId, name) =>
      using('devices', (d) => d.renameDevice(deviceId, name)),
    removeDevice: async (deviceId) =>
      using('devices', async (d) => {
        try {
          await d.removeDevice(deviceId);
        } finally {
          // Untrusted even if the API refused: checks redone without it.
          reconsider();
        }
      }),
    // In the same turn once start has made devices: the login's pop-up
    // opens inside the click that asked for it.
    login: async (provider) => using('devices', (d) => d.login(provider)),
    logout: async () => using('devices', (d) => d.logout()),
  };
}
