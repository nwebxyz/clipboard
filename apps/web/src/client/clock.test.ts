import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { realClock } from './clock.js';

// realClock is the one place real timers are used, so its own tests use
// vitest's fake ones (it looks up globalThis.setTimeout on every call).
describe('realClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('now() is the wall clock', () => {
    vi.setSystemTime(123456);
    expect(realClock.now()).toBe(123456);
  });

  test('setTimeout returns a number and runs the callback once', () => {
    const fn = vi.fn();
    const id = realClock.setTimeout(fn, 100);
    expect(typeof id).toBe('number');

    vi.advanceTimersByTime(99);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('clearTimeout stops a timer, and is harmless afterwards or for an unknown ID', () => {
    const fn = vi.fn();
    const id = realClock.setTimeout(fn, 100);
    realClock.clearTimeout(id);
    realClock.clearTimeout(id);
    realClock.clearTimeout(424242);
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();

    const fired = vi.fn();
    const done = realClock.setTimeout(fired, 10);
    vi.advanceTimersByTime(10);
    realClock.clearTimeout(done);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  test('IDs are distinct, and each clears only its own timer', () => {
    const a = vi.fn();
    const b = vi.fn();
    const idA = realClock.setTimeout(a, 10);
    const idB = realClock.setTimeout(b, 10);
    expect(idA).not.toBe(idB);

    realClock.clearTimeout(idA);
    vi.advanceTimersByTime(10);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});
