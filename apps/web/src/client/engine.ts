import { createClient } from '@connectrpc/connect';
import {
  AuthDeviceService,
  type Event,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { createAccessGate } from './access';
import { type ClipboardActions, createClipboardActions } from './actions';
import { type Clipboards, createClipboards } from './clipboards';
import { joiningHooks } from './clipboardsView';
import { createDevices, type Devices, ownerKeySigner } from './devices';
import { engineActions } from './engineActions';
import { type Identity, loadIdentity } from './identity';
import { itemAnswers } from './items/answers';
import { createItems, type Items } from './items/items';
import { createJoiner, type Joiner } from './joining/joiner';
import { createOwnerJoining, type OwnerJoining } from './joining/owner';
import { createRecords } from './joining/records';
import { heartbeatMs, presenceTtlMs } from './presenceTtl';
import { createStreamReady } from './ready';
import { createStore } from './store';
import { startLimits } from './starting';
import { createStreamRunner, type StreamRunner } from './stream';
import { callDeadline, clientInterceptors } from './transport';
import type { ClosedClipboard, Engine, EngineDeps, EngineState } from './types';

/*
 * The headless engine: everything the app does that isn't pixels. It takes
 * its transport, login, device store and clock as dependencies, keeps one
 * immutable state the UI renders, and offers the actions the UI calls
 * (engineActions.ts).
 */

/** Why an action waiting for the engine's start fails when it stops first. */
const stoppedError = () => new Error('The engine has stopped.');

export function createEngine(deps: EngineDeps): Engine {
  const store = createStore<EngineState>({
    connection: 'connecting',
    blocked: false,
    createDisabled: false,
    self: { deviceId: '', name: '', info: deps.deviceInfo('') },
    user: deps.login.current(),
    unregistered: null,
    notRemoved: null,
    loginAvailable: deps.login.available,
    loginProviders: deps.login.providers,
    loginEmail: deps.login.emailLink,
    followingLogin: false,
    loginRefused: false,
    limits: null,
    nearby: [],
    myDevices: [],
    clipboards: [],
  });
  let starting: Promise<void> | undefined;
  let stopped = false;
  /** Stops following the login: set once start has subscribed. */
  let unwatchLogin: (() => void) | undefined;
  let runner: StreamRunner | undefined;
  let answerPing: ((number: number) => void) | undefined;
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
  // Told of each clipboard that closes, as it leaves the state.
  const closedListeners = new Set<(c: ClosedClipboard) => void>();
  // Settles once start has made the parts the actions go to: an action
  // called before then waits here, and fails with start's failure, or once
  // the engine stops before they're made.
  let partsMade!: () => void;
  let partsFailed!: (err: unknown) => void;
  const made = new Promise<void>((resolve, reject) => {
    partsMade = resolve;
    partsFailed = reject;
  });
  // Nobody may be waiting: start reports its own failure.
  made.catch(() => undefined);
  // Calls that name the stream wait here while it reconnects.
  const ready = createStreamReady({
    clock: deps.clock,
    connection: () => store.get().connection,
    streamId: () => runner?.streamId,
  });

  // A bare not_found can't tell an unknown clipboard or item from an unknown
  // stream: the stream it named, if it's still the open one, is reopened,
  // taking its clipboards over, and what the new stream shows closed or
  // leaves out goes then. Paced: a stream younger than a heartbeat interval
  // is reopened only after the next RECONNECT_BACKOFF step, so a call the tab
  // sends again on every new stream can't reopen streams in a loop.
  function recheck(streamId: string) {
    if (ready.isOpen(streamId)) {
      runner?.reopen(false, { paced: true });
    }
  }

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
        devices?.onConnected();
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
        devices?.onPresence(event.value);
        reconsider();
        break;
      case 'clipboard':
        clipboards?.apply(event.value);
        break;
      case 'item':
        items?.onItem(event.value);
        break;
      case 'ping':
        answerPing?.(event.value.number);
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
      if (s) {
        owner?.onSnapshot(s);
      }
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
    if (stopped) {
      return;
    }

    const gate = createAccessGate();
    // Every request/response call but CompleteItem gets CALL_WAIT for its
    // answer, the time its login token takes included.
    const interceptors = [
      callDeadline(deps.clock),
      ...clientInterceptors({
        // Read on every call: another tab may reset the identity.
        secret: () => identity.secret,
        token: () => deps.login.token(),
        gate,
        // Behaves like create_disabled in Limits.
        onLoginRequired: () =>
          store.update((s) =>
            s.createDisabled ? s : { ...s, createDisabled: true },
          ),
        // Whichever call it answers: a new identity.
        onDeviceRefused: (sent) => void devices?.refused(sent),
        // The token was renewed before it went: the person is told.
        onLoginRefused: () =>
          store.update((s) =>
            s.loginRefused ? s : { ...s, loginRefused: true },
          ),
      }),
    ];
    const transport = deps.makeTransport(interceptors);
    const keepalive = deps.makeTransport(interceptors, { keepalive: true });
    const streamClient = createClient(PublicStreamService, transport);
    // Best effort: with no answer the API ends the stream, and it reopens.
    answerPing = (number) => {
      const streamId = runner?.streamId;
      if (streamId !== undefined) {
        void streamClient
          .answerPing({ streamId, number })
          .catch(() => undefined);
      }
    };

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
      closed(c) {
        // A copy, so a listener that unsubscribes does not skip the next one.
        for (const fn of [...closedListeners]) {
          try {
            fn(c);
          } catch {
            // A listener's own failure: the snapshot it came with, the
            // stream and the next listener go on. Nothing is logged.
          }
        }
      },
    });
    const held = clipboards;
    const leaving = createClipboardActions({
      client,
      keepaliveClient: createClient(PublicClipboardService, keepalive),
      ready,
      streamId: () => runner?.streamId,
      clipboards,
      recheck,
    });
    actions = leaving;
    devices = createDevices({
      store,
      login: deps.login,
      identity,
      devices: createClient(AuthDeviceService, transport),
      presence: createClient(PublicDeviceService, transport),
      deviceInfo: deps.deviceInfo,
      makeName: deps.makeName,
      uniqueName: deps.uniqueName,
      reopen: (fresh, paced) => runner?.reopen(fresh, { paced }),
      leaveAll: (o) => leaving.leaveAll(o),
      userChanged: reconsider,
    });
    const { account } = devices;
    const records = createRecords();
    // Item calls' error answers reach the items first, whoever called.
    const itemTransport = deps.makeTransport([
      itemAnswers((call, err) => items?.answered(call, err)),
      ...interceptors,
    ]);
    items = createItems({
      client: createClient(PublicItemService, itemTransport),
      ready,
      clock: deps.clock,
      fetch: deps.fetch,
      imagePreview: deps.imagePreview,
      records,
      view: clipboards,
      limits: () => store.get().limits,
      // The owner wraps keys only to a member it let in.
      opened: (id) => joiner?.onItemOpened(id),
      recheck,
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
      request: async (previousStreamId, refusedStreamId) => {
        // Creates on their way first, so the new stream names what they made.
        if (previousStreamId !== undefined) {
          await held.settleCreates();
        }
        const info = store.get().self.info;
        unnamed = previousStreamId === undefined ? held.heldIds() : [];
        // A fresh stream after a refused reconnect: what it gives up is left.
        if (refusedStreamId !== undefined) {
          leaving.leaveGivenUp(refusedStreamId, unnamed);
        }
        if (previousStreamId === undefined) {
          return { info, answersPings: true };
        }
        return {
          info,
          previousStreamId,
          clipboardIds: held.heldIds(),
          answersPings: true,
        };
      },
      open: (req, signal) => streamClient.subscribe(req, { signal }),
      onEvent,
      onConnection: setConnection,
      blocked: () => gate.blocked,
      silenceMs: () => presenceTtlMs(store.get().limits),
      heartbeatMs: () => heartbeatMs(store.get().limits),
    });
    // IP_BLOCKED stops everything: the stream and every call after it.
    const stopRunner = runner;
    gate.onBlocked(() => {
      store.update((s) => ({ ...s, blocked: true }));
      stopRunner.stop();
    });
    // Logged in or out, here or in another tab: devices follows it.
    const heldDevices = devices;
    unwatchLogin = deps.login.onChange(() => heldDevices.onLoginChange());
    partsMade();
    // Registered first, so the stream opens with "My devices".
    await devices.register();
    await runner.start();
    // A login or logout while the page loaded, before the engine listened.
    heldDevices.onLoginChange();
  }

  return {
    getState: () => store.get(),
    subscribe: (fn) => store.subscribe(fn),
    onClosed(fn) {
      closedListeners.add(fn);
      return () => {
        closedListeners.delete(fn);
      };
    },
    start() {
      if (starting === undefined) {
        starting = boot();
        // Fails the waiting actions if start ends without the parts: it
        // failed, or the engine stopped on the way. Once they're made, it
        // changes nothing.
        starting.then(() => partsFailed(stoppedError()), partsFailed);
      }
      return starting;
    },
    stop() {
      stopped = true;
      unwatchLogin?.();
      devices?.stop();
      partsFailed(stoppedError());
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
    // Only the email goes: the login comes later, from the link page, and
    // the engine follows it as one from another tab (onLoginChange).
    sendLoginLink: (email) => deps.login.sendLoginLink(email),

    ...engineActions(
      () => ({ clipboards, items, actions, owner, joiner, devices }),
      () => made,
      store,
      reconsider,
      () => startLimits({ store, ready, clock: deps.clock }),
    ),
  };
}
