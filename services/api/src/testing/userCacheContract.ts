import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Tier, type User, UserSchema } from '@clipboard/proto-gen';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { UserCache } from '../stores/userCache';

/*
 * What every UserCache does, run against each implementation: memory in the
 * unit tests, Redis in the integration tests. Copies expire on the real clock
 * (Redis keeps the time), so the expiry test uses a short TTL.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MINUTE = 60_000;

export function cachedUser(id: string, tier: Tier = Tier.FREE): User {
  return create(UserSchema, {
    id,
    tier,
    createdAt: timestampFromMs(1_700_000_000_000),
    updatedAt: timestampFromMs(1_700_000_100_000),
  });
}

export function describeUserCache(
  name: string,
  open: () => Promise<{ cache: UserCache; close(): Promise<void> }>,
): void {
  describe(`UserCache: ${name}`, () => {
    let cache: UserCache;
    let close: () => Promise<void>;
    let n = 0;
    const fresh = () => `u${++n}-${Math.random().toString(36).slice(2, 8)}`;

    beforeAll(async () => {
      ({ cache, close } = await open());
    });
    afterAll(async () => {
      await close();
    });

    test('a user never kept: none', async () => {
      expect(await cache.get(fresh())).toBeUndefined();
    });

    test('a kept user comes back whole', async () => {
      const user = cachedUser(fresh(), Tier.PAID);
      await cache.set(user, MINUTE);
      expect(await cache.get(user.id)).toEqual(user);
    });

    test('a second copy replaces the first', async () => {
      const id = fresh();
      await cache.set(cachedUser(id, Tier.FREE), MINUTE);
      await cache.set(cachedUser(id, Tier.PAID), MINUTE);
      expect((await cache.get(id))?.tier).toBe(Tier.PAID);
    });

    test('a copy is gone after its TTL', async () => {
      const user = cachedUser(fresh());
      await cache.set(user, 100);
      expect(await cache.get(user.id)).toEqual(user);
      await sleep(250);
      expect(await cache.get(user.id)).toBeUndefined();
    });

    test('delete drops the copy, and a user never kept is no error', async () => {
      const user = cachedUser(fresh());
      await cache.set(user, MINUTE);
      await cache.delete(user.id);
      expect(await cache.get(user.id)).toBeUndefined();
      await cache.delete(fresh());
    });

    test('each user has its own copy', async () => {
      const a = cachedUser(fresh(), Tier.FREE);
      const b = cachedUser(fresh(), Tier.PAID);
      await cache.set(a, MINUTE);
      await cache.set(b, MINUTE);
      await cache.delete(a.id);
      expect(await cache.get(a.id)).toBeUndefined();
      expect(await cache.get(b.id)).toEqual(b);
    });

    test('changing what came back changes nothing kept', async () => {
      const user = cachedUser(fresh(), Tier.FREE);
      await cache.set(user, MINUTE);
      user.tier = Tier.PAID;
      const read = await cache.get(user.id);
      read!.tier = Tier.PAID;
      expect((await cache.get(user.id))?.tier).toBe(Tier.FREE);
    });
  });
}
