import { errorName, log } from '../log';

/**
 * Runs `pass` every `interval` ms, one at a time: the next wait starts when a
 * pass ends. A pass that throws is logged as `<name> failed`, and the next
 * one still comes.
 */
export class Repeat {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(
    private readonly name: string,
    private readonly interval: number,
    private readonly pass: () => Promise<unknown>,
  ) {}

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  /** Stops, once the pass running now (if any) has finished. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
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
            log.error(`${this.name} failed`, { error: errorName(err) }),
        )
        .finally(() => {
          this.running = undefined;
          this.schedule();
        });
    }, this.interval);
    this.timer.unref?.();
  }
}
