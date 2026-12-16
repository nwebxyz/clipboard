import type { DatabaseConfig } from '@clipboard/config/server';
import { expect, test } from 'vitest';
import { openDatabase } from './open';

// Config lets through only the drivers openDatabase knows. One added there but
// not here must fail loudly, not open another database.
test('an unsupported DATABASE_DRIVER is refused', async () => {
  const config = {
    driver: 'sqlite',
    url: 'file:x',
  } as unknown as DatabaseConfig;
  await expect(openDatabase(config)).rejects.toThrow(
    'DATABASE_DRIVER "sqlite" is not supported',
  );
});
