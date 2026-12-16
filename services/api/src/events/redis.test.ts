import type { RedisClientType } from 'redis';
import { expect, test, vi } from 'vitest';
import { redisEventBus } from './redis';

test('a subscription Redis refused is tried again by the next subscriber', async () => {
  const subscribe = vi
    .fn()
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockResolvedValue(undefined);
  const subscriber = { on: vi.fn(), subscribe, unsubscribe: vi.fn() };
  const bus = redisEventBus(
    {} as RedisClientType,
    subscriber as unknown as RedisClientType,
  );
  await expect(bus.subscribe(['t'], () => {})).rejects.toThrow(
    'connection lost',
  );
  await expect(bus.subscribe(['t'], () => {})).resolves.toBeTypeOf('function');
  expect(subscribe).toHaveBeenCalledTimes(2);
});
