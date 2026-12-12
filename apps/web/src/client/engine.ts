import { ConnectError, createClient } from '@connectrpc/connect';
import {
  AuthDeviceService,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Event,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { createAccessGate } from './access.js';
import { type ClipboardActions, createClipboardActions } from './actions.js';
import { type Clipboards, createClipboards } from './clipboards.js';
import { joiningHooks } from './clipboardsView.js';
import { createDevices, type Devices, ownerKeySigner } from './devices.js';
import { type Identity, loadIdentity } from './identity.js';
import { createItems, type Items } from './items/items.js';
import { createJoiner, type Joiner } from './joining/joiner.js';
import { createOwnerJoining, type OwnerJoining } from './joining/owner.js';
import { createRecords } from './joining/records.js';
import { createStreamReady } from './ready.js';
import { createStore } from './store.js';
import { createStreamRunner, type StreamRunner } from './stream.js';
import { clientInterceptors } from './transport.js';
import type { Engine, EngineDeps, EngineState } from './types.js';

/*
 * The headless engine: everything the app does that isn't pixels. It takes
 * its transport, login, device store and clock as dependencies, keeps one
 * immutable state the UI renders, and offers the actions the UI calls.
 */

function reasonOf(err: unknown): ClipboardError_Reason | undefined {
  return ConnectError.from(err).findDetails(ClipboardErrorSchema)[0]?.reason;
}

/** A part the engine makes on start; actions before that reject. */
function started<T>(part: T | undefined): T {
  if (part === undefined) throw new Error('The engine has not started.');
  return part;
}

export function createEngine(deps: EngineDeps): Engine {
  const store = createStore<EngineState>({
    connection: 'connecting',
    blocked: false,
    createDisabled: false,
    self: { deviceId: '', name: '', info: deps.deviceInfo('') },
    user: deps.login.current(),
    loginAvailable: deps.login.available,
    limits: null,
    nearby: [],
    myDevices: [],
    clipboards: [],
  });
  let starting: Promise<void> | undefined;
  let stopped = false;
  let runner: StreamRunner | undefined;
  let clipboards: Clipboards | undefined;
  let actions: ClipboardActions | undefined;
  let owner: OwnerJoining | undefined;
  let joiner: Joiner | undefined;
  let items: Items | undefined;
  let devices: Devices | undefined;
  // The page is visible until the UI says otherwise.
  let visible = true;
  // What the tab held when it asked for a fresh stream, which won't carry it.
  let unnamed: readonly string[] = [];
  // Calls that name the stream wait here while it reconnects.
  const ready = createStreamReady({
    clock: deps.clock,
    connection: () => store.get().connection,
    streamId: () => runner?.streamId,
  });

  function setConnection(connection: EngineState['connection']) {
    store.update((s) =>
      s.connection === connection ? s : { ...s, connection },
    );
    ready.onConnection(connection);
  }

  function onEvent(e: Event) {
    const { event } = e;
    switch (event.case) {
      case 'connected':
        clipboards?.onConnected(unnamed);
        items?.onConnected();
        break;
      case 'limits':
        store.update((s) => ({
          ...s,
          limits: event.value,
          createDisabled: event.value.createDisabled,
        }));
        break;
      case 'presence':
        store.update((s) => ({
          ...s,
          nearby: event.value.nearby,
          myDevices: event.value.myDevices,
        }));
        devices?.onMyDevices(event.value.myDevices);
        reconsider();
        break;
      case 'clipboard':
        clipboards?.apply(event.value);
        break;
      case 'item':
        items?.onItem(event.value);
        break;
      // Heartbeats only keep the stream alive.
      default:
        break;
    }
  }

  /**
   * Login, the trusted list or the account's devices changed: every card
   * again (localOnly, own-device rows), and own-device joins decided again.
   */
  function reconsider() {
    for (const { clipboard } of store.get().clipboards) {
      clipboards?.refresh(clipboard.id);
      const s = clipboards?.find(clipboard.id);
      if (s) owner?.onSnapshot(s);
    }
    joiner?.reconsider();
  }

  async function boot() {
    const identity: Identity = await loadIdentity(deps.store, deps.makeName);
    const self = {
      deviceId: identity.deviceId,
      name: identity.name,
      info: deps.deviceInfo(identity.name),
    };
    store.update((s) => ({ ...s, self }));
    if (stopped) return;

    const gate = createAccessGate();
    const interceptors = clientInterceptors({
      // Read on every call: another tab may reset the identity.
      secret: () => identity.secret,
      token: () => deps.login.token(),
      gate,
      // Behaves like create_disabled in Limits.
      onLoginRequired: () =>
        store.update((s) =>
          s.createDisabled ? s : { ...s, createDisabled: true },
        ),
    });
    const transport = deps.makeTransport(interceptors);
    const keepalive = deps.makeTransport(interceptors, { keepalive: true });
    const streamClient = createClient(PublicStreamService, transport);

    const client = createClient(PublicClipboardService, transport);
    // Joining, then items, see every snapshot; they're made just below.
    const joining = joiningHooks(() => ({ owner, joiner, items }));
    const loggedIn = () => store.get().user !== null;
    clipboards = createClipboards({
      store,
      clock: deps.clock,
      client,
      ready,
      joining,
      signOwnerKey: ownerKeySigner(identity, loggedIn),
    });
    const held = clipboards;
    const leaving = createClipboardActions({
      client,
      keepaliveClient: createClient(PublicClipboardService, keepalive),
      ready,
      streamId: () => runner?.streamId,
      clipboards,
    });
    actions = leaving;
    devices = createDevices({
      store,
      login: deps.login,
      identity,
      devices: createClient(AuthDeviceService, transport),
      presence: createClient(PublicDeviceService, transport),
      deviceInfo: deps.deviceInfo,
      reopen: (fresh) => runner?.reopen(fresh),
      leaveAll: () => leaving.leaveAll(),
    });
    const { account } = devices;
    const records = createRecords();
    items = createItems({
      client: createClient(PublicItemService, transport),
      ready,
      clock: deps.clock,
      fetch: deps.fetch,
      records,
      view: clipboards,
      limits: () => store.get().limits,
    });
    const heldItems = items;
    const joiningDeps = { client, ready, records, view: clipboards, account };
    owner = createOwnerJoining({
      ...joiningDeps,
      // Keys go to a member once it's approved, by its user or its signature.
      onApproved: (id, memberId) => heldItems.onApproved(id, memberId),
    });
    joiner = createJoiner({ ...joiningDeps, visible: () => visible });
    runner = createStreamRunner({
      clock: deps.clock,
      request: async (previousStreamId) => {
        // Creates on their way first, so the new stream names what they made.
        if (previousStreamId !== undefined) await held.settleCreates();
        const info = store.get().self.info;
        unnamed = previousStreamId === undefined ? held.heldIds() : [];
        if (previousStreamId === undefined) return { info };
        return { info, previousStreamId, clipboardIds: held.heldIds() };
      },
      open: (req, signal) => streamClient.subscribe(req, { signal }),
      onEvent,
      onConnection: setConnection,
      blocked: () => gate.blocked,
    });
    // IP_BLOCKED stops everything: the stream and every call after it.
    const stopRunner = runner;
    gate.onBlocked(() => {
      store.update((s) => ({ ...s, blocked: true }));
      stopRunner.stop();
    });
    deps.login.onChange(() => {
      store.update((s) => ({ ...s, user: deps.login.current() }));
      reconsider();
    });
    // Registered first, so the stream opens with "My devices".
    await devices.register();
    await runner.start();
  }

  return {
    getState: () => store.get(),
    subscribe: (fn) => store.subscribe(fn),
    start() {
      starting ??= boot();
      return starting;
    },
    stop() {
      stopped = true;
      ready.stop();
      clipboards?.stop();
      items?.stop();
      runner?.stop();
      setConnection('stopped');
    },
    setVisible(next) {
      visible = next;
      joiner?.setVisible(next);
    },

    async startClipboard(list) {
      const id = await started(clipboards).start();
      if (list.length > 0) await started(items).add(id, list);
      return id;
    },
    addItems: async (id, list) => started(items).add(id, list),
    cancelItem: async (itemId) => started(items).cancel(itemId),
    deleteItem: async (itemId) => started(items).delete(itemId),
    download: async (itemId, sink) => started(items).download(itemId, sink),
    revealSecret: async (itemId) => started(items).revealSecret(itemId),
    extend: async (id) => started(actions).extend(id),
    newCode: async (id) => started(actions).newCode(id),
    close: async (id) => started(actions).close(id),
    leave: async (id) => started(actions).leave(id),
    leaveAllOnUnload: () => actions?.leaveAllOnUnload(),

    // Joining with a code.
    joinByCode: async (input) => started(joiner).joinByCode(input),
    approve: async (id, memberId) => started(owner).approve(id, memberId),
    reject: async (id, memberId) => started(owner).reject(id, memberId),
    showCheckCode: async (id, memberId) =>
      memberId === undefined
        ? started(joiner).showCheckCode(id)
        : started(owner).showCheckCode(id, memberId),
    removeMember: async (id, memberId) =>
      started(owner).removeMember(id, memberId),
    cancelJoin: async (id) => started(joiner).cancelJoin(id),

    // Invites on this network.
    async invite(deviceId, clipboardId) {
      const id =
        clipboardId === 'new' ? await started(clipboards).start() : clipboardId;
      try {
        await started(owner).invite(id, deviceId);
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
    letIn: async (id, memberId) => started(owner).letIn(id, memberId),
    cancelInvite: async (id, memberId) =>
      started(owner).cancelInvite(id, memberId),
    acceptInvite: async (id) => started(joiner).acceptInvite(id),
    declineInvite: async (id) => started(joiner).declineInvite(id),
    // Own devices and login.
    async trustAndAccept(id, memberId) {
      await started(owner).trustAndAccept(id, memberId);
      reconsider();
    },
    async trustOwner(id) {
      await started(joiner).trustOwner(id);
      reconsider();
    },
    renameDevice: async (deviceId, name) =>
      started(devices).renameDevice(deviceId, name),
    removeDevice: async (deviceId) => started(devices).removeDevice(deviceId),
    login: async () => started(devices).login(),
    logout: async () => started(devices).logout(),
  };
}
