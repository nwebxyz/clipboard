import { expect, test } from 'vitest';
import { DecryptError } from './errors.js';

test('DecryptError always carries the same message', () => {
  const error = new DecryptError();
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe('DecryptError');
  expect(error.message).toBe("Couldn't decrypt");
});
