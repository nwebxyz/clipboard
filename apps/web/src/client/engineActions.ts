import { ConnectError } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
} from '@clipboard/proto-gen';
import type { ClipboardActions } from './actions.js';
import type { Clipboards } from './clipboards.js';
import type { Devices } from './devices.js';
import type { Items } from './items/items.js';
import type { Joiner } from './joining/joiner.js';
import type { OwnerJoining } from './joining/owner.js';
import type { Store } from './store.js';
import type { Engine, EngineState } from './types.js';

/*
 * The actions the UI calls, each handed to the part the engine made for it
 * (engine.ts). Before the engine has started, they reject.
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
  'getState' | 'subscribe' | 'start' | 'stop' | 'setVisible'
>;

function reasonOf(err: unknown): ClipboardError_Reason | undefined {
  return ConnectError.from(err).findDetails(ClipboardErrorSchema)[0]?.reason;
}

/** A part the engine makes on start; actions before that reject. */
function started<T>(part: T | undefined): T {
  if (part === undefined) throw new Error('The engine has not started.');
  return part;
}

export function engineActions(
  parts: () => EngineParts,
  store: Store<EngineState>,
  /** The trusted list changed: cards and own-device joins again. */
  reconsider: () => void,
): EngineActions {
  const clipboards = () => started(parts().clipboards);
  const items = () => started(parts().items);
  const actions = () => started(parts().actions);
  const owner = () => started(parts().owner);
  const joiner = () => started(parts().joiner);
  const devices = () => started(parts().devices);

  return {
    async startClipboard(list) {
      const id = await clipboards().start();
      if (list.length > 0) await items().add(id, list);
      return id;
    },
    addItems: async (id, list) => items().add(id, list),
    cancelItem: async (itemId) => items().cancel(itemId),
    deleteItem: async (itemId) => items().delete(itemId),
    download: async (itemId, sink) => items().download(itemId, sink),
    revealSecret: async (itemId) => items().revealSecret(itemId),
    extend: async (id) => actions().extend(id),
    newCode: async (id) => actions().newCode(id),
    close: async (id) => actions().close(id),
    leave: async (id) => actions().leave(id),
    leaveAllOnUnload: () => parts().actions?.leaveAllOnUnload(),

    // Joining with a code.
    joinByCode: async (input) => joiner().joinByCode(input),
    approve: async (id, memberId) => owner().approve(id, memberId),
    reject: async (id, memberId) => owner().reject(id, memberId),
    showCheckCode: async (id, memberId) =>
      memberId === undefined
        ? joiner().showCheckCode(id)
        : owner().showCheckCode(id, memberId),
    removeMember: async (id, memberId) => owner().removeMember(id, memberId),
    cancelJoin: async (id) => joiner().cancelJoin(id),

    // Invites on this network.
    async invite(deviceId, clipboardId) {
      const id =
        clipboardId === 'new' ? await clipboards().start() : clipboardId;
      try {
        await owner().invite(id, deviceId);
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
    letIn: async (id, memberId) => owner().letIn(id, memberId),
    cancelInvite: async (id, memberId) => owner().cancelInvite(id, memberId),
    acceptInvite: async (id) => joiner().acceptInvite(id),
    declineInvite: async (id) => joiner().declineInvite(id),

    // Own devices and login.
    async trustAndAccept(id, memberId) {
      await owner().trustAndAccept(id, memberId);
      reconsider();
    },
    async trustOwner(id) {
      await joiner().trustOwner(id);
      reconsider();
    },
    renameDevice: async (deviceId, name) =>
      devices().renameDevice(deviceId, name),
    async removeDevice(deviceId) {
      try {
        await devices().removeDevice(deviceId);
      } finally {
        // Untrusted even if the API refused: checks redone without it.
        reconsider();
      }
    },
    login: async () => devices().login(),
    logout: async () => devices().logout(),
  };
}
