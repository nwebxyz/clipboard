import { expect, test } from 'vitest';
import { StreamRegistry } from './registry';

test('drain resolves when the tracked cleanups finish', async () => {
  const streams = new StreamRegistry();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => (finish = resolve));
  streams.track(done);
  let drained = false;
  const draining = streams.drain(60_000).then(() => (drained = true));
  await Promise.resolve();
  expect(drained).toBe(false);
  finish();
  await draining;
  expect(drained).toBe(true);
});

test('drain gives up after waitMs', async () => {
  const streams = new StreamRegistry();
  streams.track(new Promise<void>(() => {}));
  const started = Date.now();
  await streams.drain(20);
  expect(Date.now() - started).toBeLessThan(1000);
});

test('a failed cleanup neither throws from drain nor stays tracked', async () => {
  const streams = new StreamRegistry();
  streams.track(Promise.reject(new Error('gone')));
  await expect(streams.drain(1000)).resolves.toBeUndefined();
  expect(streams.size).toBe(0);
});
