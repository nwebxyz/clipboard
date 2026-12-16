import { fileURLToPath } from 'node:url';

/*
 * Folders the API reads at run time, next to src/ and dist/. Keep this module
 * directly in src/: once bundled, import.meta.url is dist/main.js, one level
 * below services/api just like src/paths.ts, so the same relative path works
 * from source (tsx, Vitest) and from the build.
 */

/** PostgreSQL migrations: one SQL file per change, applied in name order. */
export const POSTGRES_MIGRATIONS_DIR = fileURLToPath(
  new URL('../migrations/postgres', import.meta.url),
);
