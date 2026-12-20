import { expect, test } from 'vitest';
import { limiter } from './limiter';

test('runs at most `max` tasks at once, all of them in the end, whatever fails', async () => {
  const limited = limiter(3);
  let running = 0;
  let most = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) =>
      limited(async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        if (i % 4 === 0) {
          throw new Error('failed');
        }
        return i;
      }),
    ),
  );
  expect(most).toBe(3);
  expect(results.map((r) => r.status === 'fulfilled')).toEqual(
    Array.from({ length: 10 }, (_, i) => i % 4 !== 0),
  );
});
