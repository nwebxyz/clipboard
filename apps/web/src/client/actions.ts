import { type Client, Code, ConnectError } from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from './clipboardsView.js';
import type { StreamReady } from './ready.js';

/*
 * The calls a tab makes on a clipboard it's in (docs/clipboards.md): Extend,
 * New code and Close as its owner, and leaving as owner or member. The state
 * changes only when the stream says so; leaving drops the card at once. A
 * card the tab isn't in (another tab's, or one it only sees) can't be left.
 *
 * An answer that the clipboard has closed (REASON_CLOSED), or is unknown
 * (not_found while the stream the call named is still open, so it isn't
 * about the stream), drops the card as its closed snapshot would ("Errors
 * the client acts on"). Close then resolves: closed already, as asked.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

export interface ClipboardActionsDeps {
  client: ClipboardClient;
  /** For calls that must outlive the page (`leaveAllOnUnload`). */
  keepaliveClient: ClipboardClient;
  ready: StreamReady;
  /** The tab's last stream, for `leaveAllOnUnload`, which can't wait. */
  streamId(): string | undefined;
  clipboards: ClipboardsView & {
    heldIds(): string[];
    dropAll(): void;
    dropClosed(id: string): void;
  };
}

export interface ClipboardActions {
  extend(id: string): Promise<void>;
  newCode(id: string): Promise<void>;
  close(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  leaveAllOnUnload(): void;
  /**
   * Logging out, or a new identity: leaves every clipboard it holds (best
   * effort), drops every card. With `now`, it doesn't wait for the stream to
   * open: it names the last one that connected (a refused device's stream may
   * never open again).
   */
  leaveAll(now?: boolean): Promise<void>;
  /**
   * The API wouldn't let a reconnect take `ids` over from `streamId`: they're
   * left on the way out, best effort, as a tab going away leaves them.
   */
  leaveGivenUp(streamId: string, ids: readonly string[]): void;
}

export function createClipboardActions(
  deps: ClipboardActionsDeps,
): ClipboardActions {
  const { client, ready, clipboards } = deps;

  /**
   * Whether `err`, answering a call on `id` that named `streamId`, says the
   * clipboard is gone; it's dropped then.
   */
  function dropsOn(err: unknown, id: string, streamId: string): boolean {
    const e = ConnectError.from(err);
    const reason = e.findDetails(ClipboardErrorSchema)[0]?.reason;
    const closed = reason === ClipboardError_Reason.CLOSED;
    const unknown = e.code === Code.NotFound && ready.isOpen(streamId);
    if (!closed && !unknown) return false;
    clipboards.dropClosed(id);
    return true;
  }

  /** Calls `call` on the open stream; a gone clipboard is dropped. */
  async function onClipboard(
    id: string,
    call: (streamId: string) => Promise<unknown>,
  ): Promise<void> {
    const streamId = await ready.streamId();
    try {
      await call(streamId);
    } catch (err) {
      dropsOn(err, id, streamId);
      throw err;
    }
  }

  return {
    extend: (id) =>
      onClipboard(id, (streamId) => client.extendClipboard({ id, streamId })),

    newCode: (id) =>
      onClipboard(id, (streamId) =>
        client.createClipboardCode({ id, streamId }),
      ),

    async close(id) {
      const streamId = await ready.streamId();
      try {
        await client.closeClipboard({ id, streamId });
      } catch (err) {
        // Closed already, as asked.
        if (!dropsOn(err, id, streamId)) throw err;
      }
    },

    async leave(id) {
      // Only a tab in it leaves it. Leaving drops the card for good, which
      // would hide an account clipboard this tab only sees.
      const role = clipboards.find(id)?.role;
      if (role !== 'owner' && role !== 'member') {
        throw new Error("This tab isn't in this clipboard.");
      }
      await client.leaveClipboards({
        streamId: await ready.streamId(),
        clipboardIds: [id],
      });
      clipboards.dismiss(id);
    },

    leaveAllOnUnload() {
      const streamId = deps.streamId();
      const clipboardIds = clipboards.heldIds();
      if (streamId === undefined || clipboardIds.length === 0) return;
      // Best effort: the page is going away, so nobody waits for the answer.
      void deps.keepaliveClient
        .leaveClipboards({ streamId, clipboardIds })
        .catch(() => undefined);
    },

    async leaveAll(now = false) {
      const clipboardIds = clipboards.heldIds();
      if (clipboardIds.length > 0) {
        const streamId = now
          ? deps.streamId()
          : await ready.streamId().catch(() => undefined);
        if (streamId !== undefined) {
          await client
            .leaveClipboards({ streamId, clipboardIds })
            .catch(() => undefined);
        }
      }
      clipboards.dropAll();
    },

    leaveGivenUp(streamId, ids) {
      // One call each: the list the API refused was longer than the tier
      // allows now, and LeaveClipboards takes no more than that either.
      for (const id of ids) {
        void client
          .leaveClipboards({ streamId, clipboardIds: [id] })
          .catch(() => undefined);
      }
    },
  };
}
