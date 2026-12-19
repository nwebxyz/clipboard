import { errorName, log } from '../../log';
import { Repeat } from '../repeat';
import type { ItemDeps } from './life';

/*
 * The blob sweep (docs/items.md, "Deleting blobs on time"). Every instance
 * deletes the blobs that are due in the blob expiry index, every
 * BLOB_SWEEP_INTERVAL: those past their deadline, and those of items that
 * ended whose delete didn't get through. Deleting a blob twice is harmless,
 * so instances don't need to agree on who does it.
 *
 * Every BLOB_LIST_INTERVAL one instance also lists storage itself, in case
 * Redis lost the index: anything older than a clipboard can last is made due.
 */

/** Blobs taken from the index at once. */
const BATCH = 100;
/** Batches in one pass at most, so a pass always ends; the next one goes on. */
const MAX_BATCHES = 10;

export class BlobSweep {
  private readonly repeat: Repeat;

  constructor(private readonly deps: ItemDeps) {
    this.repeat = new Repeat(
      'blob sweep',
      deps.config.items.blobSweepInterval,
      async () => {
        try {
          await this.list();
        } finally {
          await this.pass();
        }
      },
    );
  }

  start(): void {
    this.repeat.start();
  }

  stop(): Promise<void> {
    return this.repeat.stop();
  }

  /** Deletes every blob due by now. Returns how many it deleted. */
  async pass(): Promise<number> {
    const { blobs } = this.deps;
    let deleted = 0;
    let failed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const keys = await blobs.due(Date.now(), BATCH);
      const results = await Promise.all(keys.map((key) => this.delete(key)));
      const gone = results.filter((r) => r === undefined).length;
      deleted += gone;
      failed += keys.length - gone;
      // With nothing deleted storage is down: the rest wait for the next pass.
      if (keys.length < BATCH || gone === 0) {
        break;
      }
    }
    if (failed > 0) {
      log.error('blob sweep: some blobs were not deleted', { failed });
    }
    return deleted;
  }

  /**
   * Makes every blob due that's older than any clipboard's, if it's this
   * instance's turn. Returns how many it found.
   */
  async list(): Promise<number> {
    const { blobs, config, storage } = this.deps;
    if (!(await blobs.takeListing(config.items.blobListInterval))) {
      return 0;
    }
    const oldest =
      Date.now() - config.clipboards.maxLifetime - config.items.storageGrace;
    let found = 0;
    for await (const keys of storage.listOlder(oldest)) {
      await blobs.set(keys, Date.now());
      found += keys.length;
    }
    return found;
  }

  /** Undefined once storage confirmed it, or why not: it's tried again one interval later, behind the others. */
  private async delete(key: string): Promise<string | undefined> {
    const { blobs, config, storage } = this.deps;
    const now = Date.now();
    try {
      await storage.remove(key);
      await blobs.remove([key], now);
      return undefined;
    } catch (err) {
      await blobs.set([key], now + config.items.blobSweepInterval);
      return errorName(err);
    }
  }
}
