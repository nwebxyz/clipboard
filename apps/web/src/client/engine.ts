import { createClient } from '@connectrpc/connect';
import {
  type Event,
  PublicClipboardService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { createAccessGate } from './access.js';
import { type Clipboards, createClipboards } from './clipboards.js';
import { type Identity, loadIdentity } from './identity.js';
import { createStore } from './store.js';
import { createStreamRunner, type StreamRunner } from './stream.js';
import { clientInterceptors } from './transport.js';
import type { Engine, EngineDeps, EngineState } from './types.js';

/*
 * The headless engine: everything the app does that isn't pixels. It takes
 * its transport, login, device store and clock as dependencies, keeps one
 * immutable state the UI renders, and offers the actions the UI calls.
 * Actions that later tasks build reject with "not implemented" until then.
 */

function notImplemented(): Promise<never> {
  return Promise.reject(new Error('not implemented'));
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

  function setConnection(connection: EngineState['connection']) {
    store.update((s) =>
      s.connection === connection ? s : { ...s, connection },
    );
  }

  function onEvent(e: Event) {
    const { event } = e;
    switch (event.case) {
      case 'connected':
        clipboards?.onConnected();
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
        break;
      case 'clipboard':
        clipboards?.apply(event.value);
        break;
      // Heartbeats only keep the stream alive. Items come with Task 7.
      default:
        break;
    }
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

    clipboards = createClipboards({
      store,
      clock: deps.clock,
      client: createClient(PublicClipboardService, transport),
      keepaliveClient: createClient(PublicClipboardService, keepalive),
      streamId: () => runner?.streamId,
    });
    const held = clipboards;
    runner = createStreamRunner({
      clock: deps.clock,
      request: async (previousStreamId) => {
        // Creates on their way first, so the new stream names what they made.
        if (previousStreamId !== undefined) await held.settleCreates();
        const info = store.get().self.info;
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
      runner?.stop();
      setConnection('stopped');
    },
    setVisible() {
      throw new Error('not implemented'); // Task 6
    },

    startClipboard: (items) =>
      clipboards ? clipboards.start(items) : notStarted(),
    extend: (id) => (clipboards ? clipboards.extend(id) : notStarted()),
    newCode: (id) => (clipboards ? clipboards.newCode(id) : notStarted()),
    close: (id) => (clipboards ? clipboards.close(id) : notStarted()),
    leave: (id) => (clipboards ? clipboards.leave(id) : notStarted()),
    leaveAllOnUnload: () => clipboards?.leaveAllOnUnload(),

    // Task 5 and 6: joining.
    joinByCode: notImplemented,
    approve: notImplemented,
    reject: notImplemented,
    letIn: notImplemented,
    showCheckCode: notImplemented,
    removeMember: notImplemented,
    invite: notImplemented,
    cancelInvite: notImplemented,
    acceptInvite: notImplemented,
    declineInvite: notImplemented,
    cancelJoin: notImplemented,
    // Task 7: items.
    addItems: notImplemented,
    cancelItem: notImplemented,
    deleteItem: notImplemented,
    download: notImplemented,
    revealSecret: notImplemented,
    // Task 8: own devices and login.
    trustAndAccept: notImplemented,
    trustOwner: notImplemented,
    renameDevice: notImplemented,
    removeDevice: notImplemented,
    login: notImplemented,
    logout: notImplemented,
  };
}

function notStarted(): Promise<never> {
  return Promise.reject(new Error('The engine has not started.'));
}
