import { defineConfig } from 'vitest/config';

// Integration tests against docker-compose's Redis, PostgreSQL and MongoDB:
//   docker compose up -d --wait redis postgres mongo
// Each test file uses its own Redis database and key prefix, PostgreSQL schema
// or MongoDB database, so runs never touch development data.
export default defineConfig({
  test: {
    include: ['src/**/*.integration.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
