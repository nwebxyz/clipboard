import { timestampMs } from '@bufbuild/protobuf/wkt';
import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  bytesEqual,
  type ClipboardKeyPair,
  generateClipboardKeyPair,
} from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type Member,
  Member_Status,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import {
  type ActivityEntry,
  type ActivityViewer,
  activityEntries,
  type ClipboardView,
  idleTtlOfNewClipboard,
} from '@clipboard/protocol';
import type { Clock } from './clock.js';
import type { Store } from './store.js';
import type {
  ClipboardState,
  EngineState,
  MemberView,
  NewItem,
} from './types.js';

/*
 * The clipboards this tab sees, as docs/clipboards.md says: each snapshot
 * replaces what the tab had, the log is built from what changed between two
 * snapshots, and the tab keeps its clipboards' key pairs in memory only.
 *
 * A clipboard is CLOSED only when a server snapshot says so: never from the
 * engine's own countdown (Review Focus 4). A closed one stays in the state,
 * with its reason, but its keys and log are gone.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface ClipboardsDeps {
  store: Store<EngineState>;
  clock: Clock;
  client: ClipboardClient;
  /** For calls that must outlive the page (`leaveAllOnUnload`). */
  keepaliveClient: ClipboardClient;
  /** The tab's current stream, which every clipboard call names. */
  streamId(): string | undefined;
}

export interface Clipboards {
  /** The clipboards this tab holds keys for, which a reconnect names. */
  heldIds(): string[];
  /** A new stream connected: drops every clipboard it holds no keys for. */
  onConnected(): void;
  /** A snapshot from the stream. */
  apply(c: Clipboard): void;
  start(items: NewItem[]): Promise<string>;
  extend(id: string): Promise<void>;
  newCode(id: string): Promise<void>;
  close(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  leaveAllOnUnload(): void;
}

const ROLES: Partial<Record<Clipboard_Viewer, ClipboardState['role']>> = {
  [Clipboard_Viewer.OWNER]: 'owner',
  [Clipboard_Viewer.MEMBER]: 'member',
  [Clipboard_Viewer.OTHER_TAB]: 'other-tab',
  [Clipboard_Viewer.NONE]: 'none',
};

const LIVE = new Set([
  Member_Status.INVITED,
  Member_Status.PENDING,
  Member_Status.JOINED,
]);

// The joining tasks fill in check codes, clicks and warnings.
function memberView(member: Member): MemberView {
  return { member, needsClick: false, awaitingLetIn: false, newDevice: false };
}

/** Whose log this is, or undefined for a tab that isn't in the clipboard. */
function logViewer(
  role: ClipboardState['role'],
  c: Clipboard,
): ActivityViewer | undefined {
  if (role === 'owner') return { role: 'owner' };
  if (role !== 'member') return undefined;
  // A member tab sees only its own device's entries: the live one, else the last.
  const own = c.members.find((m) => LIVE.has(m.status)) ?? c.members.at(-1);
  return own && { role: 'member', memberId: own.id };
}

export function createClipboards(deps: ClipboardsDeps): Clipboards {
  const { store, clock, client } = deps;
  /** The key pair this tab holds for each clipboard. Memory only. */
  const keys = new Map<string, ClipboardKeyPair>();
  /** The last snapshot of each clipboard, kept across reconnects for the log. */
  const views = new Map<string, ClipboardView>();
  /** Owner only: the idle TTL, read once from the CreateClipboard response. */
  const idleTtls = new Map<string, number>();
  /** Where each clipboard sorts: when it started, or was first seen. */
  const order = new Map<string, number>();
  /** Key pairs whose CreateClipboard is on its way. */
  const pending = new Set<ClipboardKeyPair>();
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
    keys.delete(id);
    views.delete(id);
    idleTtls.delete(id);
    order.delete(id);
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
    if (existing?.join) s.join = existing.join;
    return s;
  }

  /** Takes the key pair of a CreateClipboard whose response hasn't come yet. */
  function adopt(c: Clipboard): boolean {
    for (const keyPair of pending) {
      if (!bytesEqual(keyPair.publicKey, c.ownerPublicKey)) continue;
      pending.delete(keyPair);
      keys.set(c.id, keyPair);
      return true;
    }
    return false;
  }

  function apply(c: Clipboard) {
    if (left.has(c.id)) return;
    const existing = find(c.id);
    if (existing === undefined) {
      // Nothing to show for a closed clipboard this tab never had, and no
      // owner's view without the owner's keys.
      if (c.state === Clipboard_State.CLOSED) return;
      if (c.viewer === Clipboard_Viewer.OWNER && !keys.has(c.id) && !adopt(c)) {
        return;
      }
    }
    // A stub (closed, reason unknown) has no viewer: the role stays.
    const role =
      c.viewer === Clipboard_Viewer.UNKNOWN && existing
        ? existing.role
        : (ROLES[c.viewer] ?? 'none');
    const view: ClipboardView = { clipboard: c, items: [] };
    const viewer = logViewer(role, c);
    const added = viewer
      ? activityEntries(views.get(c.id), view, viewer, clock.now())
      : [];
    views.set(c.id, view);
    let log = [...(existing?.log ?? []), ...added];
    if (c.state === Clipboard_State.CLOSED) {
      keys.delete(c.id);
      views.delete(c.id);
      log = [];
    }
    put(stateOf(c, role, log, existing));
  }

  function streamIdOrThrow(): string {
    const id = deps.streamId();
    if (id === undefined) {
      throw new ConnectError('Not connected yet.', Code.Unavailable);
    }
    return id;
  }

  return {
    heldIds: () => [...keys.keys()],

    onConnected() {
      // The events that follow send again every one that's still open.
      const dropped = store
        .get()
        .clipboards.filter((c) => !keys.has(c.clipboard.id));
      if (dropped.length === 0) return;
      for (const c of dropped) forget(c.clipboard.id);
      store.update((s) => ({
        ...s,
        clipboards: s.clipboards.filter((c) => keys.has(c.clipboard.id)),
      }));
    },

    apply,

    async start(items) {
      if (items.length > 0) throw new Error('not implemented'); // Task 7
      const streamId = streamIdOrThrow();
      const keyPair = await generateClipboardKeyPair();
      pending.add(keyPair);
      let res: Clipboard;
      try {
        res = await client.createClipboard({
          streamId,
          ownerPublicKey: keyPair.publicKey,
          ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
        });
      } finally {
        pending.delete(keyPair);
      }
      idleTtls.set(res.id, idleTtlOfNewClipboard(res));
      const existing = find(res.id);
      if (existing === undefined) {
        keys.set(res.id, keyPair);
        apply(res);
      } else {
        // The stream brought it first, and took the key pair from `pending`.
        put(stateOf(existing.clipboard, existing.role, existing.log, existing));
      }
      return res.id;
    },

    async extend(id) {
      await client.extendClipboard({ id, streamId: streamIdOrThrow() });
    },

    async newCode(id) {
      await client.createClipboardCode({ id, streamId: streamIdOrThrow() });
    },

    async close(id) {
      try {
        await client.closeClipboard({ id, streamId: streamIdOrThrow() });
      } catch (err) {
        // Closed already, as asked: its closed snapshot is on its way.
        const reason =
          ConnectError.from(err).findDetails(ClipboardErrorSchema)[0]?.reason;
        if (reason !== ClipboardError_Reason.CLOSED) throw err;
      }
    },

    async leave(id) {
      await client.leaveClipboards({
        streamId: streamIdOrThrow(),
        clipboardIds: [id],
      });
      left.add(id);
      forget(id);
      store.update((s) => ({
        ...s,
        clipboards: s.clipboards.filter((c) => c.clipboard.id !== id),
      }));
    },

    leaveAllOnUnload() {
      const streamId = deps.streamId();
      const clipboardIds = [...keys.keys()];
      if (streamId === undefined || clipboardIds.length === 0) return;
      // Best effort: the page is going away, so nobody waits for the answer.
      void deps.keepaliveClient
        .leaveClipboards({ streamId, clipboardIds })
        .catch(() => undefined);
    },
  };
}
