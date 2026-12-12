import { describe, expect, test } from 'vitest';
import { createTestClock } from './clock.js';

describe('createTestClock', () => {
  test('starts at the given time, and at 0 by default', () => {
    expect(createTestClock().now()).toBe(0);
    expect(createTestClock(1000).now()).toBe(1000);
  });

  test('advance fires due timers in time order and ends at start + ms', async () => {
    const clock = createTestClock(1000);
    const fired: string[] = [];
    clock.setTimeout(() => fired.push('c'), 300);
    clock.setTimeout(() => fired.push('a'), 100);
    clock.setTimeout(() => fired.push('b'), 200);

    await clock.advance(250);
    expect(fired).toEqual(['a', 'b']);
    expect(clock.now()).toBe(1250);

    await clock.advance(50);
    expect(fired).toEqual(['a', 'b', 'c']);
    expect(clock.now()).toBe(1300);
  });

  test('now() is the timer’s due time while it runs', async () => {
    const clock = createTestClock(10);
    const seen: number[] = [];
    clock.setTimeout(() => seen.push(clock.now()), 40);
    clock.setTimeout(() => seen.push(clock.now()), 15);

    await clock.advance(100);
    expect(seen).toEqual([25, 50]);
    expect(clock.now()).toBe(110);
  });

  test('timers due at the same time fire in the order they were scheduled', async () => {
    const clock = createTestClock();
    const fired: number[] = [];
    clock.setTimeout(() => fired.push(1), 50);
    clock.setTimeout(() => fired.push(2), 50);
    clock.setTimeout(() => fired.push(3), 10);
    clock.setTimeout(() => fired.push(4), 50);

    await clock.advance(50);
    expect(fired).toEqual([3, 1, 2, 4]);
  });

  test('never fires a cleared timer', async () => {
    const clock = createTestClock();
    const fired: string[] = [];
    const a = clock.setTimeout(() => fired.push('a'), 10);
    clock.setTimeout(() => fired.push('b'), 20);
    clock.clearTimeout(a);

    await clock.advance(100);
    expect(fired).toEqual(['b']);
  });

  test('a timer cleared by an earlier timer in the same advance does not fire', async () => {
    const clock = createTestClock();
    const fired: string[] = [];
    const late = clock.setTimeout(() => fired.push('late'), 30);
    clock.setTimeout(() => {
      fired.push('early');
      clock.clearTimeout(late);
    }, 10);

    await clock.advance(100);
    expect(fired).toEqual(['early']);
  });

  test('clearing a timer that already fired, or an unknown ID, does nothing', async () => {
    const clock = createTestClock();
    const fired: string[] = [];
    const a = clock.setTimeout(() => fired.push('a'), 10);
    await clock.advance(10);
    clock.clearTimeout(a);
    clock.clearTimeout(9999);
    clock.setTimeout(() => fired.push('b'), 10);

    await clock.advance(10);
    expect(fired).toEqual(['a', 'b']);
  });

  test('a timer that is not due yet waits for a later advance', async () => {
    const clock = createTestClock();
    const fired: string[] = [];
    clock.setTimeout(() => fired.push('a'), 100);

    await clock.advance(99);
    expect(fired).toEqual([]);
    await clock.advance(1);
    expect(fired).toEqual(['a']);
  });

  test('a timer scheduled during the advance fires if it falls due within it', async () => {
    const clock = createTestClock();
    const fired: Array<[string, number]> = [];
    clock.setTimeout(() => {
      fired.push(['first', clock.now()]);
      clock.setTimeout(() => fired.push(['inside', clock.now()]), 30);
      clock.setTimeout(() => fired.push(['outside', clock.now()]), 90);
    }, 20);

    await clock.advance(60);
    expect(fired).toEqual([
      ['first', 20],
      ['inside', 50],
    ]);

    await clock.advance(50);
    expect(fired).toEqual([
      ['first', 20],
      ['inside', 50],
      ['outside', 110],
    ]);
  });

  test('a timer of 0 ms scheduled by a timer fires in the same advance', async () => {
    const clock = createTestClock();
    const fired: number[] = [];
    clock.setTimeout(() => {
      clock.setTimeout(() => fired.push(clock.now()), 0);
    }, 5);

    await clock.advance(5);
    expect(fired).toEqual([5]);
  });

  test('lets promise chains settle between timers', async () => {
    const clock = createTestClock();
    const log: string[] = [];
    clock.setTimeout(() => {
      log.push('first');
      void Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => log.push('first settled'));
    }, 10);
    clock.setTimeout(() => log.push('second'), 20);

    await clock.advance(20);
    expect(log).toEqual(['first', 'first settled', 'second']);
  });

  test('timer IDs are distinct', () => {
    const clock = createTestClock();
    const ids = new Set([
      clock.setTimeout(() => {}, 1),
      clock.setTimeout(() => {}, 1),
      clock.setTimeout(() => {}, 1),
    ]);
    expect(ids.size).toBe(3);
  });

  test('advance rejects a negative time', async () => {
    await expect(createTestClock().advance(-1)).rejects.toThrow(RangeError);
  });
});
