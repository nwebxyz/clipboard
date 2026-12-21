import { loadServerConfig, type ServerConfig } from '@clipboard/config/server';
import { readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

/*
 * The suite's env file: the API is started with it (.ci/scripts/smoke.sh), and
 * the tests read the same file through the API's own schema, so a limit or a
 * lifetime they check is the one the API runs with.
 */

export const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
);

export interface SmokeEnv {
  /** The env file's name without `.env`: `disk`, `s3`, … */
  readonly suite: string;
  /** SMOKE_WEB_URL: where the built web app is served. */
  readonly webUrl: string;
  /** What the API reads from the same file. */
  readonly config: ServerConfig;
  /** With `disk`: STORAGE_DISK_PATH, absolute (the API runs from the repo root). */
  readonly diskPath?: string;
}

/** The env file named by SMOKE_ENV_FILE (default e2e/env/disk.env). */
export function readSmokeEnv(
  file = process.env.SMOKE_ENV_FILE ?? 'e2e/env/disk.env',
): SmokeEnv {
  const path = isAbsolute(file) ? file : resolve(REPO_ROOT, file);
  const vars = parseEnv(readFileSync(path, 'utf8'));
  const webUrl = vars.SMOKE_WEB_URL;
  if (webUrl === undefined || webUrl === '') {
    throw new Error(`${path} has no SMOKE_WEB_URL`);
  }
  const { config } = loadServerConfig(vars);
  return {
    suite: basename(path, '.env'),
    webUrl,
    config,
    ...(config.storage.driver === 'disk'
      ? { diskPath: resolve(REPO_ROOT, config.storage.diskPath) }
      : {}),
  };
}
