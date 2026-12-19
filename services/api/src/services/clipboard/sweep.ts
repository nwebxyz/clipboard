import { CLIPBOARD_SWEEP_INTERVAL } from '@clipboard/config';
import { Code, ConnectError } from '@connectrpc/connect';
import { errorName, log } from '../../log';
import { closeTimeOf } from '../../stores/clipboards';
import type { ClipboardDomain } from './domain';
import { close, dueReason, isOpen } from './rules';

/*
 * The close sweep (docs/clipboards.md, "When a clipboard closes"): every
 * instance takes the clipboards that are due from the close-time index every
 * CLIPBOARD_SWEEP_INTERVAL and closes them, so a clipboard closes on time even
 * when no stream watches it. Instances race safely: closing is a
 * compare-and-set, and the first one wins.
 */

/** Clipboards taken from the index at once. */
const BATCH = 100;
/** Batches in one pass at most, so a pass always ends; the next one goes on. */
const MAX_BATCHES = 10;

export class CloseSweep {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly domain: ClipboardDomain,
    private readonly interval = CLIPBOARD_SWEEP_INTERVAL,
  ) {}

  /** Runs a pass every interval until `stop`. */
  start(): void {
    this.stopped = false;
    this.schedule();
  }

  /** Stops, once the pass running now (if any) has finished. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private schedule(): void {
    if (this.stopped) return;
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
    }, this.interval);
    this.timer.unref?.();
  }

  /** Closes every clipboard due by now. Returns how many it closed. */
  async pass(): Promise<number> {
    const { clipboards } = this.domain.deps;
    let closed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const ids = await clipboards.due(Date.now(), BATCH);
      const results = await Promise.all(ids.map((id) => this.closeDue(id)));
      closed += results.filter(Boolean).length;
      if (ids.length < BATCH) break;
    }
    return closed;
  }

  /** Closes one clipboard if it's still open and due. */
  private async closeDue(id: string): Promise<boolean> {
    try {
      const { result } = await this.domain.change(id, (c, now) => {
        if (!isOpen(c) || closeTimeOf(c.record) > now) return false;
        return close(c, dueReason(c, now), now);
      });
      return result;
    } catch (err) {
      // Its record expired: only the index entry is left.
      if (ConnectError.from(err).code === Code.NotFound) {
        await this.domain.deps.clipboards.unindex(id);
        return false;
      }
      log.error('close sweep: closing a clipboard failed', {
        error: errorName(err),
      });
      return false;
    }
  }
}
