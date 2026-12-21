import { create } from '@bufbuild/protobuf';
import { timestampNow } from '@bufbuild/protobuf/wkt';
import { Tier, type User, UserSchema } from '@clipboard/proto-gen';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { memoryDatabase } from '../db/memory';
import { log } from '../log';
import { memoryUserCache, type UserCache } from '../stores/recordCache';
import type { UserStore } from '../stores/users';
import { cachedUserStore } from './users';

/*
 * The user cache wraps any UserStore: a copy answers while it lasts, the
 * database otherwise. The cache is best effort: when it fails, the database
 * answers as if there were none.
 */

const TTL = 5 * 60_000;

afterEach(() => {
  vi.restoreAllMocks();
});

/** A UserStore that counts its reads, over the memory database's. */
function countingUsers(inner: UserStore = memoryDatabase().users) {
  const calls: string[] = [];
  const users: UserStore = {
    getOrCreate(userId, tier) {
      calls.push(userId);
      return inner.getOrCreate(userId, tier);
    },
  };
  return { users, calls };
}

/** A user store whose stored tier the test changes, as the payments system does. */
function payableUsers() {
  let tier = Tier.FREE;
  const users: UserStore = {
    async getOrCreate(userId) {
      const now = timestampNow();
      return create(UserSchema, {
        id: userId,
        tier,
        createdAt: now,
        updatedAt: now,
      });
    },
  };
  return { users, pay: () => (tier = Tier.PAID) };
}

const failing = (): Promise<never> => Promise.reject(new Error('cache down'));

describe('cachedUserStore', () => {
  test('the first call reads the database; the next ones the cache', async () => {
    const db = countingUsers();
    const users = cachedUserStore(db.users, memoryUserCache(), { ttl: TTL });
    const first = await users.getOrCreate('u1', Tier.FREE);
    const second = await users.getOrCreate('u1', Tier.FREE);
    const third = await users.getOrCreate('u1', Tier.FREE);
    expect(db.calls).toEqual(['u1']);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(first.id).toBe('u1');
    expect(first.tier).toBe(Tier.FREE);
  });

  test('each user is kept on its own', async () => {
    const db = countingUsers();
    const users = cachedUserStore(db.users, memoryUserCache(), { ttl: TTL });
    await users.getOrCreate('u1', Tier.FREE);
    await users.getOrCreate('u2', Tier.PAID);
    expect((await users.getOrCreate('u2', Tier.FREE)).tier).toBe(Tier.PAID);
    expect(db.calls).toEqual(['u1', 'u2']);
  });

  test('a user is kept for the TTL given', async () => {
    let now = 1_000_000;
    const db = countingUsers();
    const users = cachedUserStore(
      db.users,
      memoryUserCache(() => now),
      {
        ttl: TTL,
      },
    );
    await users.getOrCreate('u1', Tier.FREE);
    now += TTL - 1;
    await users.getOrCreate('u1', Tier.FREE);
    expect(db.calls).toEqual(['u1']);
    now += 1;
    await users.getOrCreate('u1', Tier.FREE);
    expect(db.calls).toEqual(['u1', 'u1']);
  });

  test('invalidate: the next call reads the database and sees a new tier', async () => {
    const db = payableUsers();
    const users = cachedUserStore(db.users, memoryUserCache(), { ttl: TTL });
    expect((await users.getOrCreate('u1', Tier.FREE)).tier).toBe(Tier.FREE);
    db.pay();
    expect((await users.getOrCreate('u1', Tier.FREE)).tier).toBe(Tier.FREE);
    await users.invalidate('u1');
    expect((await users.getOrCreate('u1', Tier.FREE)).tier).toBe(Tier.PAID);
  });

  test('invalidate drops only that user', async () => {
    const db = countingUsers();
    const users = cachedUserStore(db.users, memoryUserCache(), { ttl: TTL });
    await users.getOrCreate('u1', Tier.FREE);
    await users.getOrCreate('u2', Tier.FREE);
    await users.invalidate('u1');
    await users.getOrCreate('u1', Tier.FREE);
    await users.getOrCreate('u2', Tier.FREE);
    expect(db.calls).toEqual(['u1', 'u2', 'u1']);
  });

  test('a cache that fails to read: the database answers, and it is logged', async () => {
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    const db = countingUsers();
    const cache: UserCache = { ...memoryUserCache(), get: failing };
    const users = cachedUserStore(db.users, cache, { ttl: TTL });
    expect((await users.getOrCreate('u1', Tier.FREE)).id).toBe('u1');
    expect((await users.getOrCreate('u1', Tier.FREE)).id).toBe('u1');
    expect(db.calls).toEqual(['u1', 'u1']);
    expect(logged).toHaveBeenCalledWith('user cache: read failed', {
      error: 'Error: cache down',
    });
  });

  test('a cache that fails to write: the user still comes back, and it is logged', async () => {
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    const db = countingUsers();
    const cache: UserCache = { ...memoryUserCache(), set: failing };
    const users = cachedUserStore(db.users, cache, { ttl: TTL });
    expect((await users.getOrCreate('u1', Tier.PAID)).tier).toBe(Tier.PAID);
    expect(logged).toHaveBeenCalledWith('user cache: write failed', {
      error: 'Error: cache down',
    });
  });

  test('a failing database still fails, and nothing is kept', async () => {
    const cache = memoryUserCache();
    const users = cachedUserStore(
      { getOrCreate: () => Promise.reject(new Error('db down')) },
      cache,
      { ttl: TTL },
    );
    await expect(users.getOrCreate('u1', Tier.FREE)).rejects.toThrow('db down');
    expect(await cache.get('u1')).toBeUndefined();
  });

  test('invalidate tells its caller when the cache fails', async () => {
    const cache: UserCache = { ...memoryUserCache(), delete: failing };
    const users = cachedUserStore(countingUsers().users, cache, { ttl: TTL });
    await expect(users.invalidate('u1')).rejects.toThrow('cache down');
  });

  test('changing a returned user changes nothing kept', async () => {
    const users = cachedUserStore(countingUsers().users, memoryUserCache(), {
      ttl: TTL,
    });
    const first: User = await users.getOrCreate('u1', Tier.FREE);
    first.tier = Tier.PAID;
    expect((await users.getOrCreate('u1', Tier.FREE)).tier).toBe(Tier.FREE);
  });
});
