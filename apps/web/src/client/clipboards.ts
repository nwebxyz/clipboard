import { clone } from '@bufbuild/protobuf';
import type { Client } from '@connectrpc/connect';
import {
  type ClipboardKeyPair,
  generateClipboardKeyPair,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  ClipboardSchema,
  Clipboard_Viewer,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { type ActivityEntry, idleTtlOfNewClipboard } from '@clipboard/protocol';
import { createCards } from './cards';
import { createClipboardLog } from './clipboardLog';
import type { Clock } from './clock';
import type { ClipboardsView, ItemsView, JoiningHooks } from './clipboardsView';
import { awaitsOwner, isNotice } from './joining/notices';
import { createKeyring } from './keyring';
import { createPendingCreates } from './pending';
import { presenceTtlMs } from './presenceTtl';
import type { StreamReady } from './ready';
import { memberView } from './snapshot';
import type { Store } from './store';
import type { ClipboardState, ClosedClipboard, EngineState } from './types';

/*
 * The clipboards this tab sees, as docs/clipboards.md says: each snapshot
 * replaces what the tab had, the log is built from what changed between two
 * views, snapshot and items (clipboardLog.ts), and the tab keeps its
 * clipboards' key pairs in memory only. Items (items/) set each clipboard's
 * items here.
 *
 * A clipboard is CLOSED only when a server snapshot says so: never from the
 * engine's own countdown. Then its keys and log go at once, and the
 * clipboard leaves the state with its items (docs/clipboards.md, "When a
 * clipboard closes"): at once, or, while a download in it still runs, once
 * that download ends, shown closed meanwhile. A UI that wants to say so
 * learns that it closed, and why, from `closed` (Engine.onClosed); nothing of
 * its content is kept. When the tab still waited for its owner, a card says it
 * closed (joining/notices.ts).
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
  /** A closed clipboard left the state. */
  closed(c: ClosedClipboard): void;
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
  /** The cards in the state, in order. */
  const cards = createCards(store, clock);
  /** Key pairs of CreateClipboard calls on their way, or failed. */
  const creates = createPendingCreates({
    clock,
    max: () => store.get().limits?.maxClipboards ?? Number.POSITIVE_INFINITY,
    presenceTtlMs: () => presenceTtlMs(store.get().limits),
  });
  /** Clipboards this tab left: later snapshots of them are ignored. */
  const left = new Set<string>();
  /** Closed clipboards still shown while a download in them runs. */
  const closing = new Set<string>();

  const { find, put } = cards;

  /** Its keys, log and joining go; the card goes with `cards.remove`. */
  function forget(id: string) {
    keyring.forget(id);
    views.forget(id);
    idleTtls.delete(id);
    joining.forget(id);
  }

  function dismiss(id: string) {
    left.add(id);
    forget(id);
    cards.remove((x) => x === id);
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
    if (role === 'owner' && idleTtlMs !== undefined) {
      s.idleTtlMs = idleTtlMs;
    }
    return joining.decorate(s);
  }

  /**
   * Takes an owner's snapshot of a clipboard this tab made but doesn't know
   * yet: its CreateClipboard response hasn't come, or never will.
   */
  function adopt(c: Clipboard): boolean {
    if (!keyring.mayOwn(c.id)) {
      return false;
    }
    const keyPair = creates.adopt(c);
    if (keyPair === undefined || !keyring.own(c.id, keyPair)) {
      return false;
    }
    // idle_expires_at - created_at is the idle TTL only until the first
    // extend. This is the first snapshot the tab sees, and nobody else could
    // have extended it before its owner knew it.
    idleTtls.set(c.id, idleTtlOfNewClipboard(c));
    return true;
  }

  /** Takes a CreateClipboard response, unless a snapshot brought it first. */
  function own(res: Clipboard, keyPair: ClipboardKeyPair) {
    // A clipboard the tab has left stays left, whatever arrives late.
    if (left.has(res.id) || find(res.id) !== undefined) {
      return;
    }
    if (!keyring.own(res.id, keyPair)) {
      return;
    }
    // Valid here only: the response is the clipboard's first state.
    idleTtls.set(res.id, idleTtlOfNewClipboard(res));
    apply(res);
  }

  /**
   * A snapshot closed it: its keys and log go now, and the clipboard leaves
   * the state once no download runs in it.
   */
  function close(
    c: Clipboard,
    role: ClipboardState['role'],
    existing: ClipboardState | undefined,
  ) {
    const id = c.id;
    // As it was: the join ends with it.
    const waited = existing !== undefined && awaitsOwner(existing);
    keyring.close(id);
    views.forget(id);
    const next = stateOf(c, role, [], existing);
    put(next);
    joining.onSnapshot(next);
    const done = () => {
      closing.delete(id);
      forget(id);
      cards.remove((x) => x === id);
      deps.closed({ id, reason: c.closeReason });
      if (waited) {
        joining.closedWaiting(existing);
      }
    };
    const running = joining.downloadsDone(id);
    if (running === undefined) {
      return done();
    }
    closing.add(id);
    void running.then(() => {
      // Dropped meanwhile (a logout): nothing left to do.
      if (closing.has(id)) {
        done();
      }
    });
  }

  function apply(c: Clipboard) {
    if (left.has(c.id)) {
      if (!joining.reopens(c)) {
        return;
      }
      left.delete(c.id);
    }
    // Going already: nothing changes it now.
    if (closing.has(c.id)) {
      return;
    }
    // Closed is final: nothing brings a clipboard back.
    if (keyring.isClosed(c.id) && c.state !== Clipboard_State.CLOSED) {
      return;
    }
    const existing = find(c.id);
    if (existing === undefined) {
      // Nothing to show for a closed clipboard this tab never had, and no
      // owner's view without the owner's keys.
      if (c.state === Clipboard_State.CLOSED) {
        return;
      }
      const ownerView = c.viewer === Clipboard_Viewer.OWNER;
      if (ownerView && !keyring.ownerKeyPairOf(c.id) && !adopt(c)) {
        return;
      }
    }
    // Owner only for a clipboard this tab owns, whatever the viewer says.
    const role = keyring.roleIn(c, existing);
    if (role === undefined) {
      return;
    }
    if (c.state === Clipboard_State.CLOSED) {
      return close(c, role, existing);
    }
    let log = [...(existing?.log ?? []), ...views.snapshot(c, role)];
    if (c.viewer === Clipboard_Viewer.MEMBER && role === 'none') {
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
      for (const id of unnamed) {
        forget(id);
      }
      // The events that follow send again every one that's still open. One
      // closing goes once its downloads end, not now; a notice, on Dismiss.
      const gone = (id: string) =>
        !keyring.holds(id) && !closing.has(id) && !isNotice(id);
      for (const c of cards.all()) {
        if (gone(c.clipboard.id)) {
          forget(c.clipboard.id);
        }
      }
      cards.remove(gone);
    },

    apply,
    find,
    ownerKeyPairOf: (id) => keyring.ownerKeyPairOf(id),
    memberKeyPairOf: (id) => keyring.memberKeyPairOf(id),
    setMemberKeyPair: (id, keyPair) => keyring.setMemberKeyPair(id, keyPair),
    dropMemberKeyPair: (id) => keyring.dropMemberKeyPair(id),

    refresh(id) {
      const e = find(id);
      if (e) {
        put(stateOf(e.clipboard, e.role, e.log, e));
      }
    },

    show(c) {
      // Never over a clipboard this tab owns, nor one that closed.
      if (!keyring.mayShow(c.id)) {
        return false;
      }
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
      if (e === undefined) {
        return;
      }
      const added = views.items(e, seen) ?? [];
      put({ ...e, items, log: [...e.log, ...added] });
    },

    appendLog(id, entries) {
      const e = find(id);
      // A closed clipboard's log is gone.
      if (e === undefined || !views.has(id)) {
        return;
      }
      put({ ...e, log: [...e.log, ...entries] });
    },

    dropClosed(id) {
      const e = find(id);
      // Gone, or going, already.
      if (e === undefined || closing.has(id)) {
        return;
      }
      if (e.clipboard.state === Clipboard_State.CLOSED) {
        return;
      }
      // Its last snapshot, closed: why is unknown here.
      const c = clone(ClipboardSchema, e.clipboard);
      c.state = Clipboard_State.CLOSED;
      close(c, e.role, e);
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
      for (const { clipboard } of cards.all()) {
        if (keyring.holds(clipboard.id)) {
          left.add(clipboard.id);
        }
        forget(clipboard.id);
      }
      closing.clear();
      cards.remove(() => true);
    },

    stop() {
      closing.clear();
      creates.stop();
    },
  };
}
