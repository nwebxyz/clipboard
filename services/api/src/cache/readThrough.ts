import { errorName, log } from '../log';
import type { RecordCache } from '../stores/recordCache';

/*
 * What the cached stores share: a read that a copy answers while it lasts,
 * and cache calls that are best effort, so a failing cache costs database
 * reads and never a call.
 */

/**
 * The record from its copy, else from `load`, whose answer is kept for `ttl`.
 * An answer of none isn't kept.
 */
export async function readThrough<T, R extends T | undefined>(
  name: string,
  cache: RecordCache<T>,
  id: string,
  ttl: number,
  load: () => Promise<R>,
): Promise<T | R> {
  const cached = await bestEffort(name, 'read', () => cache.get(id));
  if (cached !== undefined) {
    return cached;
  }
  const record = await load();
  if (record !== undefined) {
    await bestEffort(name, 'write', () => cache.set(record as T, ttl));
  }
  return record;
}

/** Runs a cache call; a failure is logged and reads as no answer. */
export async function bestEffort<T>(
  name: string,
  what: 'read' | 'write' | 'delete',
  run: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (err) {
    log.error(`${name}: ${what} failed`, { error: errorName(err) });
    return undefined;
  }
}
