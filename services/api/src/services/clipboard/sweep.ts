import { Member_Status } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { errorName, log } from '../../log';
import { closeTimeOf } from '../../stores/clipboards';
import type { OpenInvite } from '../../stores/openInvites';
import type { ClipboardDomain } from './domain';
import { close, dueReason, isOpen, moveMember } from './rules';

/*
 * The close sweep (docs/clipboards.md, "When a clipboard closes"): every
 * instance takes the clipboards that are due from the close-time index every
 * CLIPBOARD_SWEEP_INTERVAL and closes them, so a clipboard closes on time even
 * when no stream watches it. Instances race safely: closing is a
 * compare-and-set, and the first one wins. A clipboard it finds closed or
 * expired is one nobody cleaned up after: it deletes the items that are left.
 *
 * It also ends invites whose device went offline (docs/joining.md, "What each
 * store holds"): an invite last confirmed online PRESENCE_TTL / 2 ago is
 * confirmed again while its device is online, and cancelled once it was last
 * confirmed 1.5 × PRESENCE_TTL ago, so it ends between PRESENCE_TTL and
 * 1.5 × PRESENCE_TTL after its device went offline.
 */

/** Clipboards taken from the index at once. */
const BATCH = 100;
/** Batches in one pass at most, so a pass always ends; the next one goes on. */
const MAX_BATCHES = 10;

export class CloseSweep {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly domain: ClipboardDomain) {}

  /** Runs a pass every interval until `stop`. */
  start(): void {
    this.stopped = false;
    this.schedule();
  }

  /** Stops, once the pass running now (if any) has finished. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
    }
    this.timer = undefined;
    await this.running;
  }

  private schedule(): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      this.running = this.pass()
        .then(
          () => undefined,
          (err: unknown) =>
            log.error('close sweep failed', { error: errorName(err) }),
        )
        .finally(() => {
          this.running = undefined;
          this.schedule();
        });
    }, this.domain.deps.config.clipboards.sweepInterval);
    this.timer.unref?.();
  }

  /** Closes every clipboard due by now, then ends the invites due. Returns how many clipboards it closed. */
  async pass(): Promise<number> {
    const { clipboards } = this.domain.deps;
    let closed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const ids = await clipboards.due(Date.now(), BATCH);
      const results = await Promise.all(ids.map((id) => this.closeDue(id)));
      closed += results.filter(Boolean).length;
      if (ids.length < BATCH) {
        break;
      }
    }
    await this.expireInvites();
    return closed;
  }

  /**
   * Confirms the invites whose device is online, and cancels the ones whose
   * device was last confirmed online 1.5 × PRESENCE_TTL ago. Returns how many
   * it cancelled.
   */
  async expireInvites(): Promise<number> {
    const { invites, presence } = this.domain.deps;
    const ttl = this.domain.presenceTtl;
    const now = Date.now();
    const expired = await invites.due(now - 1.5 * ttl, BATCH);
    const stale = await invites.due(now - ttl / 2, BATCH);
    const online = await presence.onlineDevices([
      ...new Set([...expired, ...stale].map((i) => i.deviceId)),
    ]);
    await Promise.all(
      [...expired, ...stale]
        .filter((i) => online.has(i.deviceId))
        .map((i) => invites.seen(i, now)),
    );
    const ended = await Promise.all(
      expired
        .filter((i) => !online.has(i.deviceId))
        .map((i) => this.endInvite(i)),
    );
    return ended.filter(Boolean).length;
  }

  /** Cancels an invite nobody holds yet; one that's gone or moved on just leaves the index. */
  private async endInvite(invite: OpenInvite): Promise<boolean> {
    try {
      const { result } = await this.domain.change(
        invite.clipboardId,
        (c, now) => {
          const m = c.members.find(
            (x) =>
              x.id === invite.memberId &&
              x.status === Member_Status.INVITED &&
              x.streamId === '',
          );
          if (m === undefined || !isOpen(c)) {
            return false;
          }
          moveMember(m, Member_Status.CANCELLED, now);
          return true;
        },
      );
      // Cancelling it took it out of the index; anything else, this does.
      if (!result) {
        await this.domain.deps.invites.remove(invite);
      }
      return result;
    } catch (err) {
      if (ConnectError.from(err).code === Code.NotFound) {
        await this.domain.deps.invites.remove(invite);
        return false;
      }
      log.error('close sweep: ending an invite failed', {
        error: errorName(err),
      });
      return false;
    }
  }

  /** Closes one clipboard if it's still open and due; cleans up after one that's closed or expired. */
  private async closeDue(id: string): Promise<boolean> {
    try {
      const found = await this.domain
        .change(id, (c, now) => {
          if (!isOpen(c) || closeTimeOf(c.record) > now) {
            return false;
          }
          return close(c, dueReason(c, now), now);
        })
        .catch((err: unknown) => {
          if (ConnectError.from(err).code === Code.NotFound) {
            return undefined;
          }
          throw err;
        });
      if (found?.result) {
        return true;
      }
      if (found === undefined || !isOpen(found.clipboard)) {
        await this.domain.cleanUp(id);
      }
      return false;
    } catch (err) {
      log.error('close sweep: closing a clipboard failed', {
        error: errorName(err),
      });
      return false;
    }
  }
}
