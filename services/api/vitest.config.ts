import { defineConfig } from 'vitest/config';

// Unit tests: no Docker, no network. Integration tests (*.integration.test.ts)
// run against docker-compose's Redis, PostgreSQL and MongoDB with
// `yarn test:integration`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.integration.test.ts'],
  },
});
