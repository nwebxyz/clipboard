import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { Client } from '@connectrpc/connect';
import {
  type ClipboardKeyPair,
  generateClipboardKeyPair,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { type ActivityEntry, idleTtlOfNewClipboard } from '@clipboard/protocol';
import { createClipboardLog } from './clipboardLog.js';
import type { Clock } from './clock.js';
import type {
  ClipboardsView,
  ItemsView,
  JoiningHooks,
} from './clipboardsView.js';
import { createKeyring } from './keyring.js';
import { createPendingCreates } from './pending.js';
import type { StreamReady } from './ready.js';
import { memberView } from './snapshot.js';
import type { Store } from './store.js';
import type { ClipboardState, EngineState } from './types.js';

/*
 * The clipboards this tab sees, as docs/clipboards.md says: each snapshot
 * replaces what the tab had, the log is built from what changed between two
 * views, snapshot and items (clipboardLog.ts), and the tab keeps its
 * clipboards' key pairs in memory only. Items (items/) set each clipboard's
 * items here.
 *
 * A clipboard is CLOSED only when a server snapshot says so: never from the
 * engine's own countdown (Review Focus 4). A closed one stays in the state,
 * with its reason, but its keys and log are gone.
 *
 * Joining (joining/) decorates each state with what only this tab knows (check
 * codes, warnings, its own join) and acts on each snapshot through the hooks.
 *
 * Which clipboards the tab owns is decided locally, never by a snapshot's
 * `viewer` (keyring.ts): only `own` and `adopt` make it the owner.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface ClipboardsDeps {
  store: Store<EngineState>;
  clock: Clock;
  client: ClipboardClient;
  /** The open stream a create names (waits for a reconnect). */
  ready: StreamReady;
  joining: JoiningHooks;
  /**
   * The owner's signature on a new clipboard key, signed in only
   * (docs/joining.md, "The signatures"); undefined when logged out.
   */
  signOwnerKey(publicKey: Uint8Array): Promise<Uint8Array | undefined>;
}

export interface Clipboards extends ClipboardsView, ItemsView {
  /**
   * Before a reconnect: waits, for a while, for CreateClipboard calls still
   * on their way, so `heldIds` names what they made.
   */
  settleCreates(): Promise<void>;
  /** The clipboards this tab holds keys for, which a reconnect names. */
  heldIds(): string[];
  /**
   * A new stream connected: drops every clipboard it holds no keys for, and
   * `unnamed`, held but not named by the request (a fresh stream names none),
   * which no stream brings back to this tab (docs/clipboards.md,
   * "Reconnecting").
   */
  onConnected(unnamed: readonly string[]): void;
  /** A snapshot from the stream. */
  apply(c: Clipboard): void;
  /** Starts an empty clipboard; items (items/) adds what it starts with. */
  start(): Promise<string>;
  /**
   * Drops every card and key, after a logout left them: the ones it held
   * stay left; account clipboards it only saw come back after a login.
   */
  dropAll(): void;
  /** The engine stops: gives up creates on their way and their timers. */
  stop(): void;
}

export function createClipboards(deps: ClipboardsDeps): Clipboards {
  const { store, clock, client, ready, joining } = deps;
  /** Key pairs, in memory only, and which clipboards the tab owns. */
  const keyring = createKeyring();
  /** The last view of each clipboard, which the log's lines come from. */
  const views = createClipboardLog(clock);
  /** Owner only: the idle TTL, read once from the clipboard's first state. */
  const idleTtls = new Map<string, number>();
  /** Where each clipboard sorts: when it started, or was first seen. */
  const order = new Map<string, number>();
  /** Key pairs of CreateClipboard calls on their way, or failed. */
  const creates = createPendingCreates({
    clock,
    max: () => store.get().limits?.maxClipboards ?? Number.POSITIVE_INFINITY,
  });
  /** Clipboards this tab left: later snapshots of them are ignored. */
  const left = new Set<string>();

  const find = (id: string) =>
    store.get().clipboards.find((c) => c.clipboard.id === id);

  function put(next: ClipboardState) {
    const id = next.clipboard.id;
    if (!order.has(id)) {
      const created = next.clipboard.createdAt;
      order.set(id, created ? timestampMs(created) : clock.now());
    }
    const at = (c: ClipboardState) => order.get(c.clipboard.id) ?? 0;
    store.update((s) => ({
      ...s,
      clipboards: [
        ...s.clipboards.filter((c) => c.clipboard.id !== id),
        next,
      ].sort((a, b) => at(b) - at(a)),
    }));
  }

  function forget(id: string) {
    keyring.forget(id);
    views.forget(id);
    idleTtls.delete(id);
    order.delete(id);
    joining.forget(id);
  }

  function dismiss(id: string) {
    left.add(id);
    forget(id);
    store.update((s) => ({
      ...s,
      clipboards: s.clipboards.filter((c) => c.clipboard.id !== id),
    }));
  }

  function stateOf(
    c: Clipboard,
    role: ClipboardState['role'],
    log: ActivityEntry[],
    existing: ClipboardState | undefined,
  ): ClipboardState {
    const s: ClipboardState = {
      clipboard: c,
      role,
      items: existing?.items ?? [],
      members: c.members.map(memberView),
      log,
      localOnly: role === 'owner' && !c.onAccount && store.get().user !== null,
    };
    const idleTtlMs = idleTtls.get(c.id);
    if (role === 'owner' && idleTtlMs !== undefined) s.idleTtlMs = idleTtlMs;
    return joining.decorate(s);
  }

  /**
   * Takes an owner's snapshot of a clipboard this tab made but doesn't know
   * yet: its CreateClipboard response hasn't come, or never will.
   */
  function adopt(c: Clipboard): boolean {
    if (!keyring.mayOwn(c.id)) return false;
    const keyPair = creates.adopt(c);
    if (keyPair === undefined || !keyring.own(c.id, keyPair)) return false;
    // idle_expires_at - created_at is the idle TTL only until the first
    // extend. This is the first snapshot the tab sees, and nobody else could
    // have extended it before its owner knew it.
    idleTtls.set(c.id, idleTtlOfNewClipboard(c));
    return true;
  }

  /** Takes a CreateClipboard response, unless a snapshot brought it first. */
  function own(res: Clipboard, keyPair: ClipboardKeyPair) {
    // A clipboard the tab has left stays left, whatever arrives late.
    if (left.has(res.id) || find(res.id) !== undefined) return;
    if (!keyring.own(res.id, keyPair)) return;
    // Valid here only: the response is the clipboard's first state.
    idleTtls.set(res.id, idleTtlOfNewClipboard(res));
    apply(res);
  }

  function apply(c: Clipboard) {
    if (left.has(c.id)) {
      if (!joining.reopens(c)) return;
      left.delete(c.id);
    }
    // Closed is final: nothing brings a clipboard back.
    if (keyring.isClosed(c.id) && c.state !== Clipboard_State.CLOSED) return;
    const existing = find(c.id);
    if (existing === undefined) {
      // Nothing to show for a closed clipboard this tab never had, and no
      // owner's view without the owner's keys.
      if (c.state === Clipboard_State.CLOSED) return;
      const ownerView = c.viewer === Clipboard_Viewer.OWNER;
      if (ownerView && !keyring.ownerKeyPairOf(c.id) && !adopt(c)) return;
    }
    // Owner only for a clipboard this tab owns, whatever the viewer says.
    const role = keyring.roleIn(c, existing);
    if (role === undefined) return;
    let log = [...(existing?.log ?? []), ...views.snapshot(c, role)];
    if (c.state === Clipboard_State.CLOSED) {
      keyring.close(c.id);
      views.forget(c.id);
      log = [];
    } else if (c.viewer === Clipboard_Viewer.MEMBER && role === 'none') {
      // Its entry ended (docs/joining.md, "Leaving and removing").
      log = [];
    }
    const next = stateOf(c, role, log, existing);
    put(next);
    joining.onSnapshot(next);
  }

  return {
    settleCreates: () => creates.settle(),

    heldIds: () => keyring.heldIds(),

    onConnected(unnamed) {
      creates.onConnected();
      // Lost to this tab: the new stream didn't take them over.
      for (const id of unnamed) forget(id);
      // The events that follow send again every one that's still open.
      const dropped = store
        .get()
        .clipboards.filter((c) => !keyring.holds(c.clipboard.id));
      if (dropped.length === 0) return;
      for (const c of dropped) forget(c.clipboard.id);
      store.update((s) => ({
        ...s,
        clipboards: s.clipboards.filter((c) => keyring.holds(c.clipboard.id)),
      }));
    },

    apply,
    find,
    ownerKeyPairOf: (id) => keyring.ownerKeyPairOf(id),
    memberKeyPairOf: (id) => keyring.memberKeyPairOf(id),
    setMemberKeyPair: (id, keyPair) => keyring.setMemberKeyPair(id, keyPair),
    dropMemberKeyPair: (id) => keyring.dropMemberKeyPair(id),

    refresh(id) {
      const e = find(id);
      if (e) put(stateOf(e.clipboard, e.role, e.log, e));
    },

    show(c) {
      // Never over a clipboard this tab owns, nor one that closed.
      if (!keyring.mayShow(c.id)) return false;
      left.delete(c.id);
      // A new start for its log: what it logs comes from the stream.
      views.forget(c.id);
      // A lookup answer is a stranger's view, whatever its viewer says.
      put(stateOf(c, 'none', [], find(c.id)));
      return true;
    },

    dismiss,

    setItems(id, items, seen) {
      const e = find(id);
      if (e === undefined) return;
      const added = views.items(e, seen) ?? [];
      put({ ...e, items, log: [...e.log, ...added] });
    },

    appendLog(id, entries) {
      const e = find(id);
      // A closed clipboard's log is gone.
      if (e === undefined || !views.has(id)) return;
      put({ ...e, log: [...e.log, ...entries] });
    },

    async start() {
      const keyPair = await generateClipboardKeyPair();
      const ownerKeySignature = await deps.signOwnerKey(keyPair.publicKey);
      // A create goes out only on an open stream: a reconnect waits for it.
      const streamId = await ready.streamId();
      return creates.run(
        keyPair,
        (signal) =>
          client.createClipboard(
            {
              streamId,
              ownerPublicKey: keyPair.publicKey,
              ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
              ...(ownerKeySignature && { ownerKeySignature }),
            },
            { signal },
          ),
        (res) => own(res, keyPair),
      );
    },

    dropAll() {
      for (const c of store.get().clipboards) {
        const id = c.clipboard.id;
        if (keyring.holds(id)) left.add(id);
        forget(id);
      }
      store.update((s) => ({ ...s, clipboards: [] }));
    },

    stop: () => creates.stop(),
  };
}
