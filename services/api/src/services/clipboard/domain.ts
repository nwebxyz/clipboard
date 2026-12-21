import { timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type Clipboard,
  Member_Status,
  type PresenceRecord,
  Tier,
} from '@clipboard/proto-gen';
import { generateCode } from '@clipboard/protocol';
import type { PublicCaller } from '../../auth/caller';
import { rateLimited, unavailable } from '../../errors';
import { log } from '../../log';
import type { ClipboardIndexStore } from '../../stores/clipboardIndexes';
import {
  type ClipboardStore,
  copyClipboard,
  type StoredClipboard,
} from '../../stores/clipboards';
import type { CodeStore } from '../../stores/codes';
import { topics } from '../../stores/events';
import type { OpenInviteStore } from '../../stores/openInvites';
import type { PresenceStore } from '../../stores/presence';
import type { RateLimiter } from '../../stores/rateLimiter';
import { type ItemDeps, ItemLife } from '../item/life';
import { settleAll } from '../settle';
import { isStreamId } from '../stream/streamId';
import {
  clipboardLimit,
  closed,
  notOwner,
  unknownClipboard,
  unknownStream,
} from './errors';
import {
  inAccount,
  inDevice,
  inStream,
  isId,
  isOpen,
  partiesOf,
  pruneEnded,
} from './rules';
import { buildView, streamsOf, type Tab, viewerOf } from './views';

/*
 * The clipboard domain over its stores (docs/clipboards.md, docs/joining.md),
 * shared by the clipboard handlers, the stream and the close sweep. Every
 * change to a clipboard goes through `change`: the clipboard is written in one
 * compare-and-set, then everything that follows from it is brought in line
 * (codes, the account and device indexes, the anonymous clipboard slots, the
 * open invites, its items) and every stream that may see it hears.
 */

/** What the clipboard domain is built from. */
export interface ClipboardDeps extends ItemDeps {
  readonly presence: PresenceStore;
  readonly clipboards: ClipboardStore;
  readonly codes: CodeStore;
  readonly indexes: ClipboardIndexStore;
  readonly invites: OpenInviteStore;
  readonly rateLimiter: RateLimiter;
}

/** How often a free code is looked for before giving up: 30 bits make a clash rare. */
const CODE_TRIES = 16;

/** How often `changeLive` reads the streams again before giving up. */
const LIVE_TRIES = 4;

/** Thrown inside a change whose streams were read before another stream came in. */
const STALE = Symbol('stale');

export const TIERS: Readonly<Record<PublicCaller['tier'], Tier>> = {
  anonymous: Tier.ANONYMOUS,
  free: Tier.FREE,
  paid: Tier.PAID,
};

/** A tab as a view sees it, from its stream's record. */
export function tabOf(stream: PresenceRecord): Tab {
  return {
    streamId: stream.streamId,
    deviceId: stream.deviceId,
    userId: stream.userId,
  };
}

export class ClipboardDomain {
  /** How items end, with the clipboard or on their own. */
  readonly itemLife: ItemLife;

  constructor(readonly deps: ClipboardDeps) {
    this.itemLife = new ItemLife(deps);
  }

  get presenceTtl(): number {
    return this.deps.config.presence.ttl;
  }

  /**
   * The caller's stream a request names: it must be open, of the caller's
   * device, and opened under the same login (a call made signed out never acts
   * for a signed-in tab of the same browser). Anything else is not_found.
   */
  async stream(
    caller: PublicCaller,
    streamId: string,
  ): Promise<PresenceRecord> {
    if (!isStreamId(streamId)) {
      throw unknownStream();
    }
    const stream = await this.deps.presence.get(streamId);
    if (
      stream === undefined ||
      stream.deviceId !== caller.device.id ||
      stream.userId !== caller.user?.id
    ) {
      throw unknownStream();
    }
    return stream;
  }

  /** The clipboard, open or closed. Unknown: not_found. */
  async load(id: string): Promise<StoredClipboard> {
    const clipboard = isId(id) ? await this.deps.clipboards.get(id) : undefined;
    if (clipboard === undefined) {
      throw unknownClipboard();
    }
    return clipboard;
  }

  /**
   * Changes a clipboard: `edit` runs on its current state, with the entries
   * that ended PRESENCE_TTL ago already deleted, and may throw to refuse (it
   * may run more than once, so it does no I/O). Then what follows from the
   * change is brought in line, and the streams hear. Unknown: not_found.
   */
  async change<T>(
    id: string,
    edit: (clipboard: StoredClipboard, now: number) => T,
  ): Promise<{ clipboard: StoredClipboard; result: T }> {
    if (!isId(id)) {
      throw unknownClipboard();
    }
    let before: StoredClipboard | undefined;
    const done = await this.deps.clipboards.update(id, (c, now) => {
      before = copyClipboard(c);
      pruneEnded(c, now, this.presenceTtl);
      return edit(c, now);
    });
    if (done === undefined || before === undefined) {
      throw unknownClipboard();
    }
    const written =
      done.clipboard.record.updatedAt === undefined ||
      before.record.updatedAt === undefined ||
      timestampMs(done.clipboard.record.updatedAt) !==
        timestampMs(before.record.updatedAt);
    if (written) {
      await this.settle(before, done.clipboard);
    }
    return done;
  }

  /**
   * What follows from a written change, best effort (each index is checked
   * again where it counts): a closed clipboard's code cools down; the users,
   * devices and streams no longer in it leave its indexes and slots; invites
   * that ended leave the open-invite index; items go with the clipboard, or
   * with the owner or member who left; and the streams hear.
   */
  async settle(before: StoredClipboard, after: StoredClipboard): Promise<void> {
    const { codes, indexes, invites, config } = this.deps;
    const id = after.record.id;
    const now = Date.now();
    const steps: [string, Promise<unknown>][] = [];
    if (!isOpen(after)) {
      steps.push(['clean up', this.cleanUp(id)]);
    } else {
      steps.push(['settle items', this.itemLife.settle(before, after)]);
    }
    if (isOpen(before) && !isOpen(after)) {
      steps.push([
        'retire code',
        codes.retire(
          after.record.code,
          id,
          now + config.clipboards.codeCooldown,
        ),
      ]);
    }
    const was = partiesOf(before);
    const is = partiesOf(after);
    for (const user of union(was.users, is.users)) {
      if (inAccount(before, user) && !inAccount(after, user)) {
        steps.push([
          'leave account index',
          indexes.removeFromAccount(user, id),
        ]);
      }
    }
    for (const device of union(was.devices, is.devices)) {
      if (inDevice(before, device) && !inDevice(after, device)) {
        steps.push([
          'leave device index',
          indexes.removeFromDevice(device, id),
        ]);
      }
    }
    for (const stream of union(was.streams, is.streams)) {
      if (inStream(before, stream) && !inStream(after, stream)) {
        steps.push(['free slot', this.freeSlot(stream, id)]);
      }
    }
    const stillInvited = new Set(
      isOpen(after)
        ? after.members
            .filter((m) => m.status === Member_Status.INVITED)
            .map((m) => m.id)
        : [],
    );
    for (const m of before.members) {
      if (!isOpen(before) || m.status !== Member_Status.INVITED) {
        continue;
      }
      if (stillInvited.has(m.id)) {
        continue;
      }
      steps.push([
        'end invite',
        invites.remove({
          clipboardId: id,
          memberId: m.id,
          deviceId: m.deviceId,
        }),
      ]);
    }
    steps.push(['publish', this.publish(before, after)]);
    await settleAll('clipboard', steps);
  }

  /**
   * A closed clipboard's items and blobs go, and only then does it leave the
   * close-time index: if this doesn't get that far, the close sweep does it
   * again. Safe to repeat, also once the clipboard's record has expired.
   */
  async cleanUp(id: string): Promise<void> {
    await this.itemLife.closed(id);
    await this.deps.clipboards.unindex(id);
  }

  /** Tells every stream that may see the clipboard that it changed. */
  async publish(...states: StoredClipboard[]): Promise<void> {
    const sent = new Set<string>();
    let id = '';
    for (const c of states) {
      id = c.record.id;
      if (c.record.owner !== undefined) {
        sent.add(topics.clipboardDevice(c.record.owner.deviceId));
      }
      for (const m of c.members) {
        sent.add(topics.clipboardDevice(m.deviceId));
      }
      if (c.record.onAccount && c.record.ownerUserId !== undefined) {
        sent.add(topics.clipboardUser(c.record.ownerUserId));
      }
    }
    await Promise.all([...sent].map((t) => this.deps.events.publish(t, id)));
  }

  /** The clipboard as `tab` sees it now, or undefined when it doesn't see it. */
  async view(c: StoredClipboard, tab: Tab): Promise<Clipboard | undefined> {
    return (await this.views([c], tab)).get(c.record.id);
  }

  /** Each clipboard as `tab` sees it now, by ID; the ones it doesn't see are left out. */
  async views(
    clipboards: readonly StoredClipboard[],
    tab: Tab,
  ): Promise<Map<string, Clipboard>> {
    const now = Date.now();
    const seen = clipboards
      .map((c) => ({ c, viewer: viewerOf(c, tab, now, this.presenceTtl) }))
      .filter((x) => x.viewer !== undefined);
    const live = await this.deps.presence.liveStreams(
      seen.flatMap(({ c }) => streamsOf(c)),
    );
    const views = new Map<string, Clipboard>();
    for (const { c, viewer } of seen) {
      views.set(
        c.record.id,
        buildView(c, viewer!, tab, {
          live,
          now,
          presenceTtl: this.presenceTtl,
        }),
      );
    }
    return views;
  }

  // ── Codes ──────────────────────────────────────────────────────────────

  /**
   * Counts a new code against the caller's code limit: per user signed in,
   * per public IP anonymous. Bare resource_exhausted past it.
   */
  async countCode(caller: PublicCaller): Promise<void> {
    const allowed =
      caller.user === undefined
        ? await this.deps.rateLimiter.consume('codesPerIp', caller.ipGroup)
        : await this.deps.rateLimiter.consume('codesPerUser', caller.user.id);
    if (!allowed) {
      throw rateLimited();
    }
  }

  /**
   * Takes a random code that's neither in use nor cooling down for the
   * clipboard. It's kept past the clipboard's last possible close and the
   * cool-down, so a code whose clipboard vanished still cools down.
   */
  async claimCode(clipboardId: string, maxExpiresAt: number): Promise<string> {
    const { config } = this.deps;
    const keepUntil =
      maxExpiresAt + this.presenceTtl + config.clipboards.codeCooldown;
    for (let i = 0; i < CODE_TRIES; i++) {
      const code = generateCode();
      if (await this.deps.codes.claim(code, clipboardId, keepUntil)) {
        return code;
      }
    }
    log.error('no free clipboard code', { tries: CODE_TRIES });
    throw unavailable();
  }

  // ── The clipboard limit ────────────────────────────────────────────────

  /**
   * Takes a place under the caller's clipboard limit for the clipboard
   * (docs/clipboards.md, "Starting a clipboard"): signed in, in the account
   * index (LIMIT_<TIER>_MAX_CLIPBOARDS distinct clipboards; one the user is in
   * already takes none); anonymous, in the stream's record
   * (PresenceRecord.clipboard_ids). Entries that no longer count are dropped
   * first. Returns what gives the place back if the call fails later.
   */
  async takeSlot(
    caller: PublicCaller,
    stream: PresenceRecord,
    clipboardId: string,
    maxExpiresAt: number,
  ): Promise<() => Promise<void>> {
    const max = this.deps.config.tiers[caller.tier].maxClipboards;
    if (caller.user !== undefined) {
      const userId = caller.user.id;
      const { indexes } = this.deps;
      // In it already (another of the user's devices): it takes no place, and
      // giving back must not take the user out.
      if ((await indexes.account(userId)).includes(clipboardId)) {
        return async () => {};
      }
      let added = await indexes.addToAccount(
        userId,
        clipboardId,
        maxExpiresAt,
        max,
      );
      if (!added) {
        const ids = await indexes.account(userId);
        const found = await this.deps.clipboards.getMany(ids);
        const stale = ids.filter((id) => {
          const c = found.get(id);
          return c === undefined || !inAccount(c, userId);
        });
        await Promise.all(
          stale.map((id) => indexes.removeFromAccount(userId, id)),
        );
        if (stale.length > 0) {
          added = await indexes.addToAccount(
            userId,
            clipboardId,
            maxExpiresAt,
            max,
          );
        }
      }
      if (!added) {
        throw clipboardLimit();
      }
      return () => indexes.removeFromAccount(userId, clipboardId);
    }
    if (max === null) {
      return async () => {};
    }
    const { presence } = this.deps;
    let stale = new Set<string>();
    if (stream.clipboardIds.length >= max) {
      const found = await this.deps.clipboards.getMany(stream.clipboardIds);
      stale = new Set(
        stream.clipboardIds.filter((id) => {
          const c = found.get(id);
          return c === undefined || !inStream(c, stream.streamId);
        }),
      );
    }
    let added = false;
    const taken = await presence.update(stream.streamId, (r) => {
      r.clipboardIds = r.clipboardIds.filter((id) => !stale.has(id));
      added = !r.clipboardIds.includes(clipboardId);
      if (!added) {
        return;
      }
      if (r.clipboardIds.length >= max) {
        throw clipboardLimit();
      }
      r.clipboardIds.push(clipboardId);
    });
    if (taken === undefined) {
      throw unknownStream();
    }
    return added
      ? () => this.freeSlot(stream.streamId, clipboardId)
      : async () => {};
  }

  /**
   * `change`, for an edit that needs to know which of the clipboard's streams
   * are open (an active owner, a live tab holding an entry). `prepare` runs
   * first on the current state, with the streams read, and may do I/O (take a
   * place under a limit, add an index entry) and return what undoes it if the
   * write doesn't happen. If the clipboard names another stream by the time
   * it's written, it all runs again.
   */
  async changeLive<T>(
    id: string,
    prepare: (
      clipboard: StoredClipboard,
      live: ReadonlySet<string>,
    ) => Promise<(() => Promise<void>) | undefined>,
    edit: (
      clipboard: StoredClipboard,
      now: number,
      live: ReadonlySet<string>,
    ) => T,
  ): Promise<{ clipboard: StoredClipboard; result: T }> {
    for (let i = 0; i < LIVE_TRIES; i++) {
      const current = await this.load(id);
      pruneEnded(current, Date.now(), this.presenceTtl);
      const checked = new Set(streamsOf(current));
      const live = await this.deps.presence.liveStreams([...checked]);
      const undo = await prepare(current, live);
      try {
        return await this.change(id, (c, now) => {
          if (!streamsOf(c).every((s) => checked.has(s))) {
            throw STALE;
          }
          return edit(c, now, live);
        });
      } catch (err) {
        await undo?.();
        if (err !== STALE) {
          throw err;
        }
      }
    }
    throw unavailable();
  }

  /** Gives back a stream's anonymous place for a clipboard, if it holds one. */
  async freeSlot(streamId: string, clipboardId: string): Promise<void> {
    const stream = await this.deps.presence.get(streamId);
    if (stream === undefined || !stream.clipboardIds.includes(clipboardId)) {
      return;
    }
    await this.deps.presence.update(streamId, (r) => {
      r.clipboardIds = r.clipboardIds.filter((id) => id !== clipboardId);
    });
  }
}

/** Refuses a clipboard that has closed: failed_precondition, REASON_CLOSED. */
export function assertOpen(c: StoredClipboard): void {
  if (!isOpen(c)) {
    throw closed();
  }
}

/** Refuses any tab but the clipboard's owner tab: permission_denied. */
export function assertOwnerTab(
  c: StoredClipboard,
  stream: PresenceRecord,
): void {
  if (c.record.ownerStreamId !== stream.streamId) {
    throw notOwner();
  }
}

/** The latest a clipboard can close: what its index entries last until. */
export function maxExpiryOf(c: StoredClipboard): number {
  return timestampMs(c.record.maxExpiresAt!);
}

function union<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> {
  return new Set([...a, ...b]);
}
