/*
 * This instance's streams, each tracked from when it opens until its cleanup
 * (remove the record, tell the network) is done, so shutdown can wait for
 * them before closing Redis.
 */
export class StreamRegistry {
  private readonly pending = new Set<Promise<void>>();

  /** Streams still open or cleaning up. */
  get size(): number {
    return this.pending.size;
  }

  track(done: Promise<void>): void {
    const settled = done.then(
      () => undefined,
      () => undefined,
    );
    this.pending.add(settled);
    void settled.then(() => this.pending.delete(settled));
  }

  /** Resolves once every tracked stream has cleaned up, or after `waitMs`. */
  async drain(waitMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([Promise.all(this.pending), timeout]);
    clearTimeout(timer);
  }
}
