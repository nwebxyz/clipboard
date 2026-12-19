import { toBase64Url } from '@clipboard/crypto';
import { expect, vi } from 'vitest';
import type { ItemState, Engine } from '../types';
import type { TestClock } from './clock';
import { clipboardOf } from './engine';

/* Helpers the item tests share. */

export const KB = 1024;

/** Test-clock time each wait moves on per look. */
const STEP_MS = 250;

/** `n` random bytes, so a part sent in the wrong place shows. */
export function sample(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  // getRandomValues fills at most 64 KiB at a time.
  for (let i = 0; i < n; i += 65536) {
    crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  }
  return out;
}

/** A short fingerprint of `bytes`, so a failed comparison prints little. */
export async function digest(bytes: Uint8Array | Blob): Promise<string> {
  const data =
    bytes instanceof Blob
      ? await bytes.arrayBuffer()
      : new Uint8Array(bytes).buffer;
  return toBase64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  );
}

/**
 * Waits for `check` to pass, moving the test clock on while it waits: the
 * mock storage's delays run on it, so uploads and downloads move only then.
 */
export async function until(
  clock: TestClock,
  check: () => void,
  timeout = 15_000,
): Promise<void> {
  await vi.waitFor(
    async () => {
      await clock.advance(STEP_MS);
      check();
    },
    { timeout, interval: 2 },
  );
}

/** `p`'s outcome, moving the test clock on until it settles. */
export async function settle<T>(clock: TestClock, p: Promise<T>): Promise<T> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  await until(clock, () => expect(done).toBe(true));
  return p;
}

export function itemsOf(engine: Engine, id: string): ItemState[] {
  return clipboardOf(engine, id).items;
}

export function itemOf(
  engine: Engine,
  id: string,
  itemId: string,
): ItemState | undefined {
  return itemsOf(engine, id).find((i) => i.item.id === itemId);
}

/** The item this tab added last. */
export function lastMine(engine: Engine, id: string): ItemState {
  const mine = itemsOf(engine, id).filter((i) => i.mine);
  const last = mine.at(-1);
  if (last === undefined) {
    throw new Error('this tab has added no item');
  }
  return last;
}
