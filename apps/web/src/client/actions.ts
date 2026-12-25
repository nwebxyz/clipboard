import {
  type Client,
  Code,
  ConnectError,
  createContextValues,
} from '@connectrpc/connect';
import {
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import type { ClipboardsView } from './clipboardsView';
import type { StreamReady } from './ready';
import { WITHOUT_LOGIN } from './transport';

/*
 * The calls a tab makes on a clipboard it's in (docs/clipboards.md): Extend,
 * New code and Close as its owner, and leaving as owner or member. The state
 * changes only when the stream says so; leaving drops the card at once. A
 * card the tab isn't in (another tab's, or one it only sees) can't be left.
 *
 * An answer that the clipboard has closed (REASON_CLOSED) drops the card as
 * its closed snapshot would ("Errors the client acts on"); Close then
 * resolves: closed already, as asked. A bare not_found may be about the
 * stream rather than the clipboard: while the stream the call named is open,
 * the tab reopens it (`recheck`), and the new stream drops the card only if
 * it shows the clipboard closed.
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
  /**
   * A bare not_found answered a call that named `streamId`: the stream is
   * reopened, if it's still the open one, to see what's gone.
   */
  recheck(streamId: string): void;
}

export interface ClipboardActions {
  extend(id: string): Promise<void>;
  newCode(id: string): Promise<void>;
  close(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  leaveAllOnUnload(): void;
  /**
   * Logging out, or a new identity: leaves every clipboard it holds (best
   * effort, one try), and drops every card. It names the open stream, once
   * one opens within STREAM_OPEN_WAIT, else the last one that connected (the
   * API takes a leave from a stream that's gone). With `now`, it names the
   * last one at once (a refused device's stream may never open again). With
   * `withoutLogin`, it goes as this device alone, one clipboard per call (an
   * anonymous list names no more than one tier allows).
   */
  leaveAll(o?: { now?: boolean; withoutLogin?: boolean }): Promise<void>;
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
   * clipboard has closed; it's dropped then. A bare not_found has the stream
   * rechecked.
   */
  function dropsOn(err: unknown, id: string, streamId: string): boolean {
    const e = ConnectError.from(err);
    const reason = e.findDetails(ClipboardErrorSchema)[0]?.reason;
    if (reason === ClipboardError_Reason.CLOSED) {
      clipboards.dropClosed(id);
      return true;
    }
    if (e.code === Code.NotFound) {
      deps.recheck(streamId);
    }
    return false;
  }

  /** Calls `call` on the open stream; a closed clipboard is dropped. */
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
        if (!dropsOn(err, id, streamId)) {
          throw err;
        }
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
      if (streamId === undefined) {
        return;
      }
      const clipboardIds = clipboards.heldIds();
      // Best effort: the page is going away, so nobody waits for the answer.
      // Sent in no clipboard too: the API may never see the stream close, and
      // would keep the device online.
      void deps.keepaliveClient
        .leaveClipboards({ streamId, clipboardIds, tabClosing: true })
        .catch(() => undefined);
    },

    async leaveAll(o = {}) {
      const clipboardIds = clipboards.heldIds();
      if (clipboardIds.length > 0) {
        const streamId = o.now
          ? deps.streamId()
          : await ready.streamId().catch(() => deps.streamId());
        if (streamId !== undefined) {
          const leave = (
            ids: string[],
            contextValues = createContextValues(),
          ) =>
            client
              .leaveClipboards(
                { streamId, clipboardIds: ids },
                { contextValues },
              )
              .catch(() => undefined);
          if (o.withoutLogin) {
            const anonymous = createContextValues().set(WITHOUT_LOGIN, true);
            await Promise.all(clipboardIds.map((id) => leave([id], anonymous)));
          } else {
            await leave(clipboardIds);
          }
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
