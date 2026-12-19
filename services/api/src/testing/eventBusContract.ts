import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { EventBus } from '../stores/events';

/*
 * What every EventBus does, run against each implementation: memory in the
 * unit tests, Redis in the integration tests.
 */

/** Resolves once `check` passes, or fails after about a second. */
export async function eventually(
  check: () => void | Promise<void>,
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await check();
      return;
    } catch (err) {
      if (i >= 100) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

export function describeEventBus(
  name: string,
  open: () => Promise<{ bus: EventBus; close(): Promise<void> }>,
): void {
  describe(`EventBus: ${name}`, () => {
    let bus: EventBus;
    let close: () => Promise<void>;
    let n = 0;
    const topic = () => `topic${++n}_${Math.random().toString(36).slice(2)}`;

    beforeAll(async () => {
      ({ bus, close } = await open());
    });
    afterAll(async () => {
      await close();
    });

    test('a subscriber gets a published topic', async () => {
      const [a, b] = [topic(), topic()];
      const onEvent = vi.fn();
      const unsubscribe = await bus.subscribe([a, b], onEvent);
      await bus.publish(b);
      await eventually(() => expect(onEvent).toHaveBeenCalledWith(b, ''));
      await unsubscribe();
    });

    test("topics it didn't subscribe to don't arrive", async () => {
      const [mine, other] = [topic(), topic()];
      const onEvent = vi.fn();
      const unsubscribe = await bus.subscribe([mine], onEvent);
      await bus.publish(other);
      await bus.publish(mine);
      await eventually(() => expect(onEvent).toHaveBeenCalledTimes(1));
      expect(onEvent).toHaveBeenCalledWith(mine, '');
      await unsubscribe();
    });

    test('a message comes with its topic', async () => {
      const t = topic();
      const onEvent = vi.fn();
      const unsubscribe = await bus.subscribe([t], onEvent);
      await bus.publish(t, 'clipboard-1');
      await eventually(() =>
        expect(onEvent).toHaveBeenCalledWith(t, 'clipboard-1'),
      );
      await unsubscribe();
    });

    test('two local subscribers share a topic; unsubscribing one keeps the other', async () => {
      const t = topic();
      const [first, second] = [vi.fn(), vi.fn()];
      const unsubscribeFirst = await bus.subscribe([t], first);
      const unsubscribeSecond = await bus.subscribe([t], second);
      await unsubscribeFirst();
      await bus.publish(t);
      await eventually(() => expect(second).toHaveBeenCalledWith(t, ''));
      expect(first).not.toHaveBeenCalled();
      await unsubscribeSecond();
    });
  });
}
