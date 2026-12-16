import { expect, test } from 'vitest';
import { describeEventBus } from '../testing/eventBusContract';
import { memoryEventBus, topics } from './events';

describeEventBus('memory', async () => ({
  bus: memoryEventBus(),
  close: async () => {},
}));

test('presence topics are per IP group and per user', () => {
  expect(topics.ip('203.0.113.7')).toBe('presence:ip:203.0.113.7');
  expect(topics.user('u1')).toBe('presence:user:u1');
});
