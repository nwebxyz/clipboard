import { equals } from '@bufbuild/protobuf';
import {
  type Clipboard,
  Clipboard_State,
  ClipboardSchema,
} from '@clipboard/proto-gen';
import type { PublicCaller } from '../../auth/caller';
import { topics } from '../../stores/events';
import type { StoredClipboard } from '../../stores/clipboards';
import type { ClipboardDomain } from '../clipboard/domain';
import { inStream, isId } from '../clipboard/rules';
import { closedStub, type Tab } from '../clipboard/views';

/*
 * The clipboards on one stream (docs/clipboards.md, "One stream per tab"):
 * each one the tab sees, in its own view, sent again whenever it changes, at
 * most once per STREAM_EVENT_INTERVAL. A tab sees the clipboards it owns or
 * holds an entry in, the invites and "Open in another tab" of its device, and
 * signed in, its account's clipboards. It learns of them from the indexes
 * when it opens and from clipboard events after that; each event names one
 * clipboard, and the stream rebuilds only that one. Every clipboard it knows
 * is rebuilt each PRESENCE_TTL / 3 as well, so an owner or member whose
 * stream ended shows inactive without any event.
 */

interface Known {
  /** What the tab was last sent, if anything. */
  last: Clipboard | undefined;
  /** When it was last built: it's built again STREAM_EVENT_INTERVAL later at the soonest. */
  builtAt: number;
  dirty: boolean;
}

export class ClipboardFeed {
  private readonly known = new Map<string, Known>();
  /** Events may have been lost (the bus reconnected): look in the indexes again. */
  private resync = false;

  constructor(
    private readonly domain: ClipboardDomain,
    private readonly tab: Tab,
    private readonly caller: PublicCaller,
  ) {}

  /** STREAM_EVENT_INTERVAL. */
  private get interval(): number {
    return this.domain.deps.config.streams.eventInterval;
  }

  /** The clipboard topics this stream listens to: its device's, and its account's. */
  get topics(): string[] {
    return [
      topics.clipboardDevice(this.tab.deviceId),
      ...(this.caller.user === undefined
        ? []
        : [topics.clipboardUser(this.caller.user.id)]),
    ];
  }

  /** A clipboard event: `message` is the clipboard's ID, empty when events may have been lost. */
  heard(message: string): void {
    if (message === '') {
      this.resync = true;
      this.markAll();
      return;
    }
    if (!isId(message)) {
      return;
    }
    const known = this.known.get(message);
    if (known === undefined) {
      this.known.set(message, { last: undefined, builtAt: 0, dirty: true });
    } else {
      known.dirty = true;
    }
  }

  /** Rebuild everything at the next chance: owners and members may have gone inactive. */
  markAll(): void {
    for (const known of this.known.values()) {
      known.dirty = true;
    }
  }

  /** When something is due to be built, or Infinity. */
  get dueAt(): number {
    if (this.resync) {
      return 0;
    }
    let at = Infinity;
    for (const known of this.known.values()) {
      if (known.dirty) {
        at = Math.min(at, known.builtAt + this.interval);
      }
    }
    return at;
  }

  /**
   * On a reconnect, moves to this stream what `previousStreamId` owned or
   * held among `listed`, when that was one of the caller's device's streams
   * (docs/clipboards.md, "Reconnecting"): only the tab knows its stream ID,
   * so naming it proves it's the same tab. The streams that see them hear.
   */
  async takeOver(
    previousStreamId: string,
    listed: readonly string[],
  ): Promise<void> {
    const { streamId, deviceId } = this.tab;
    const counted: string[] = [];
    await Promise.all(
      [...new Set(listed)].filter(isId).map(async (id) => {
        try {
          const { clipboard } = await this.domain.change(id, (c) => {
            if (
              c.record.ownerStreamId === previousStreamId &&
              c.record.owner?.deviceId === deviceId
            ) {
              c.record.ownerStreamId = streamId;
            }
            for (const m of c.members) {
              if (m.streamId === previousStreamId && m.deviceId === deviceId) {
                m.streamId = streamId;
              }
            }
          });
          if (inStream(clipboard, streamId)) {
            counted.push(id);
          }
        } catch {
          // Gone, or a store failed: it comes as a stub, or on the next event.
        }
      }),
    );
    // What it moved counts toward this stream's anonymous clipboard limit.
    if (this.caller.user === undefined && counted.length > 0) {
      await this.domain.deps.presence.update(streamId, (r) => {
        r.clipboardIds = [...new Set([...r.clipboardIds, ...counted])];
      });
    }
  }

  /**
   * The first clipboard events: every clipboard the tab sees that's open, and
   * of the ones it listed, each one in its closed state, or a stub when the
   * API no longer knows it.
   */
  async first(listed: readonly string[]): Promise<Clipboard[]> {
    const listedIds = [...new Set(listed)].filter(isId);
    const ids = new Set([...listedIds, ...(await this.indexed())]);
    const found = await this.domain.deps.clipboards.getMany([...ids]);
    const views = await this.domain.views([...found.values()], this.tab);
    const now = Date.now();
    const sent: Clipboard[] = [];
    for (const id of ids) {
      const view = views.get(id);
      const isListed = listedIds.includes(id);
      if (!found.has(id)) {
        if (isListed) {
          sent.push(closedStub(id));
        }
        continue;
      }
      if (view === undefined) {
        continue;
      }
      if (view.state === Clipboard_State.CLOSED) {
        if (isListed) {
          sent.push(view);
        }
        continue;
      }
      // An event that came while this read keeps it marked.
      const dirty = this.known.get(id)?.dirty ?? false;
      this.known.set(id, { last: view, builtAt: now, dirty });
      sent.push(view);
    }
    return sent;
  }

  /**
   * Builds the clipboards that changed and are due, and returns the views
   * that differ from what the tab has. A closed one is sent once, then
   * forgotten; one the tab no longer sees is forgotten without an event.
   */
  async build(): Promise<Clipboard[]> {
    if (this.resync) {
      this.resync = false;
      for (const id of await this.indexed()) {
        if (!this.known.has(id)) {
          this.known.set(id, { last: undefined, builtAt: 0, dirty: true });
        }
      }
    }
    const now = Date.now();
    const due = [...this.known.entries()]
      .filter(([, k]) => k.dirty && now >= k.builtAt + this.interval)
      .map(([id]) => id);
    if (due.length === 0) {
      return [];
    }
    // Before reading: an event that comes while this builds marks it again.
    for (const id of due) {
      const known = this.known.get(id)!;
      known.dirty = false;
      known.builtAt = now;
    }
    const found = await this.domain.deps.clipboards.getMany(due);
    const views = await this.domain.views([...found.values()], this.tab);
    const sent: Clipboard[] = [];
    for (const id of due) {
      const known = this.known.get(id)!;
      const view = this.viewOf(id, found.get(id), views.get(id), known);
      if (view === undefined) {
        if (!known.dirty) {
          this.known.delete(id);
        }
        continue;
      }
      if (
        known.last === undefined ||
        !equals(ClipboardSchema, view, known.last)
      ) {
        sent.push(view);
      }
      known.last = view;
      if (view.state === Clipboard_State.CLOSED) {
        this.known.delete(id);
      }
    }
    return sent;
  }

  /** What to send for a clipboard, or undefined when the tab doesn't see it (any more). */
  private viewOf(
    id: string,
    clipboard: StoredClipboard | undefined,
    view: Clipboard | undefined,
    known: Known,
  ): Clipboard | undefined {
    if (clipboard !== undefined) {
      return view;
    }
    // Gone without the tab seeing it close: it gets the stub, once.
    const wasOpen =
      known.last !== undefined && known.last.state !== Clipboard_State.CLOSED;
    return wasOpen ? closedStub(id) : undefined;
  }

  /** The clipboards the indexes name for this tab: its device's, and signed in, its account's. */
  private async indexed(): Promise<string[]> {
    const { indexes } = this.domain.deps;
    const [device, account] = await Promise.all([
      indexes.device(this.tab.deviceId),
      this.caller.user === undefined
        ? []
        : indexes.account(this.caller.user.id),
    ]);
    return [...device, ...account];
  }
}
