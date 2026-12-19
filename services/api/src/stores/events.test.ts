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

test('clipboard topics are per device and per user, apart from presence', () => {
  expect(topics.clipboardDevice('d1')).toBe('clipboard:device:d1');
  expect(topics.clipboardUser('u1')).toBe('clipboard:user:u1');
});
