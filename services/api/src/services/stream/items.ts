import { toBinary } from '@bufbuild/protobuf';
import {
  type Clipboard,
  Clipboard_State,
  Clipboard_Viewer,
  type Item,
  type ItemRecord,
  ItemSchema,
  Member_Status,
  MemberState,
} from '@clipboard/proto-gen';
import { createHash } from 'node:crypto';
import type { ClipboardDomain } from '../clipboard/domain';
import { isOpen } from '../clipboard/rules';
import type { Tab } from '../clipboard/views';
import { type Role, roleOf } from '../item/rules';
import { endedView, itemView } from '../item/views';

/*
 * The items on one stream (docs/items.md, "Who sees what"). The tab gets a
 * clipboard's items right after the clipboard, when it opens and when it
 * joins; after that, each item an event names, in the tab's own view, at most
 * once per STREAM_EVENT_INTERVAL and only when that view changed. An item
 * that ended is sent once in its final state, to a tab that had it.
 *
 * What was last sent is kept as a hash: a view holds up to
 * ITEM_HEADER_MAX_SIZE, and a tab may see hundreds.
 */

interface Known {
  readonly clipboardId: string;
  /** A hash of the view the tab was last sent, if any. */
  last: string | undefined;
  /** When it was last built: it's built again STREAM_EVENT_INTERVAL later at the soonest. */
  builtAt: number;
  dirty: boolean;
}

export class ItemFeed {
  /** The tab's role in each clipboard it was sent, where it has one. */
  private readonly roles = new Map<string, Role>();
  private readonly known = new Map<string, Known>();
  /** Events may have been lost (the bus reconnected): look at every item again. */
  private lost = false;

  constructor(
    private readonly domain: ClipboardDomain,
    private readonly tab: Tab,
  ) {}

  private get interval(): number {
    return this.domain.deps.config.streams.eventInterval;
  }

  /**
   * An item event. One in a clipboard the tab has no role in (yet) is for
   * another tab of the device, or comes with the rest once the tab has one.
   */
  heard(clipboardId: string, itemId: string): void {
    if (this.roles.has(clipboardId)) {
      this.mark(clipboardId, itemId);
    }
  }

  /** Events may have been lost. */
  resync(): void {
    this.lost = this.roles.size > 0;
  }

  /** When something is due to be built, or Infinity. */
  get dueAt(): number {
    if (this.lost) {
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
   * The items to send after `view`, the clipboard the tab was just sent: all
   * it sees when the tab is new in it, none when nothing changed. When the
   * tab isn't in it any more, or it closed, its items are forgotten.
   */
  async after(view: Clipboard): Promise<Item[]> {
    const role = roleIn(view);
    const before = this.roles.get(view.id);
    if (role === undefined) {
      this.forget(view.id);
      return [];
    }
    if (before !== undefined && before.memberId === role.memberId) {
      return [];
    }
    // Before reading: an event that comes while this reads marks its item.
    this.roles.set(view.id, role);
    const records = await this.domain.deps.items.list(view.id);
    const now = Date.now();
    return records.flatMap((record) => {
      const item = itemView(record, role);
      if (item === undefined) {
        return [];
      }
      this.known.set(record.id, {
        clipboardId: view.id,
        last: hashOf(item),
        builtAt: now,
        dirty: this.known.get(record.id)?.dirty ?? false,
      });
      return [item];
    });
  }

  /**
   * Builds the items that changed and are due, and returns the views that
   * differ from what the tab has. `restart` when one the tab has vanished
   * without its final state (events were lost for longer than that is kept):
   * only a new stream makes the tab drop it.
   */
  async build(): Promise<Item[] | 'restart'> {
    const { items, clipboards } = this.domain.deps;
    if (this.lost) {
      this.lost = false;
      await this.markEverything();
    }
    const now = Date.now();
    const due = new Map<string, string[]>();
    for (const [itemId, known] of this.known) {
      if (known.dirty && now >= known.builtAt + this.interval) {
        // Before reading: an event that comes while this builds marks it again.
        known.dirty = false;
        known.builtAt = now;
        const ids = due.get(known.clipboardId) ?? [];
        ids.push(itemId);
        due.set(known.clipboardId, ids);
      }
    }
    if (due.size === 0) {
      return [];
    }
    // In this order: an item leaves the live ones only with a final state or
    // after its clipboard closed, so one that's in neither says which it was.
    const read = await Promise.all(
      [...due].map(async ([clipboardId, ids]) => {
        const live = await items.getMany(clipboardId, ids);
        const gone = ids.filter((id) => !live.has(id));
        const ended =
          gone.length === 0
            ? new Map<string, ItemRecord>()
            : await items.ended(clipboardId, gone);
        return { clipboardId, ids, live, ended };
      }),
    );
    const found = await clipboards.getMany([...due.keys()]);
    const sent: Item[] = [];
    for (const { clipboardId, ids, live, ended } of read) {
      const c = found.get(clipboardId);
      const role =
        c !== undefined && isOpen(c) ? roleOf(c, this.tab) : undefined;
      for (const id of ids) {
        const known = this.known.get(id);
        if (known === undefined) {
          continue;
        }
        const record = live.get(id);
        if (role !== undefined && record !== undefined) {
          const view = itemView(record, role);
          const hash = view && hashOf(view);
          if (view !== undefined && hash !== known.last) {
            known.last = hash;
            sent.push(view);
          }
          continue;
        }
        this.known.delete(id);
        // The closed clipboard, or the tab's own leaving, says the rest.
        if (role === undefined || known.last === undefined) {
          continue;
        }
        const final = ended.get(id);
        if (final === undefined) {
          return 'restart';
        }
        sent.push(endedView(final));
      }
    }
    return sent;
  }

  private mark(clipboardId: string, itemId: string): void {
    const known = this.known.get(itemId);
    if (known !== undefined) {
      known.dirty = true;
      return;
    }
    this.known.set(itemId, {
      clipboardId,
      last: undefined,
      builtAt: 0,
      dirty: true,
    });
  }

  /** Every item the tab has, and every one it may not have heard of. */
  private async markEverything(): Promise<void> {
    for (const known of this.known.values()) {
      known.dirty = true;
    }
    await Promise.all(
      [...this.roles.keys()].map(async (clipboardId) => {
        for (const { id } of await this.domain.deps.items.list(clipboardId)) {
          this.mark(clipboardId, id);
        }
      }),
    );
  }

  private forget(clipboardId: string): void {
    this.roles.delete(clipboardId);
    for (const [id, known] of this.known) {
      if (known.clipboardId === clipboardId) {
        this.known.delete(id);
      }
    }
  }
}

/** The tab's role as its own view of the clipboard shows it. */
function roleIn(view: Clipboard): Role | undefined {
  if (view.state !== Clipboard_State.OPEN) {
    return undefined;
  }
  if (view.viewer === Clipboard_Viewer.OWNER) {
    return view.ownerState === MemberState.GONE
      ? undefined
      : { memberId: undefined };
  }
  // A member tab's view has only its own device's entries, and of those at
  // most one is joined: the tab's own, or the view would say OTHER_TAB.
  const joined =
    view.viewer === Clipboard_Viewer.MEMBER
      ? view.members.find((m) => m.status === Member_Status.JOINED)
      : undefined;
  return joined && { memberId: joined.id };
}

/** 16 bytes: two views of one item never clash by chance. */
const hashOf = (item: Item): string =>
  createHash('sha256')
    .update(toBinary(ItemSchema, item))
    .digest('base64url')
    .slice(0, 22);
