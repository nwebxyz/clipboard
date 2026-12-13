import type { UserConfig, UserConfigFnObject } from 'vite';
import { afterEach, expect, test, vi } from 'vitest';
import viteConfig from '../vite.config.js';
import { readConfig } from './config.js';

/*
 * A build keeps the demo's code exactly when the page would run the demo:
 * it defines VITE_API_URL as readConfig reads it, and src/bootstrap.ts
 * compares that value as it is.
 */

afterEach(() => vi.unstubAllEnvs());

/** What a build defines as VITE_API_URL with `raw` in its environment. */
function builtApiUrl(raw: string): unknown {
  vi.stubEnv('VITE_API_URL', raw);
  const config = (viteConfig as UserConfigFnObject)({
    command: 'build',
    mode: 'production',
  }) as UserConfig;
  return JSON.parse(String(config.define?.['import.meta.env.VITE_API_URL']));
}

test.each([' mock', 'mock\n', '\tmock ', ' /', 'https://api.example.test '])(
  'VITE_API_URL=%j: the build decides as the page does',
  (raw) => {
    const demo = readConfig({ VITE_API_URL: raw }, 'build').api.kind === 'mock';
    const built = builtApiUrl(raw);
    expect(built).toBe(raw.trim());
    expect(built === 'mock').toBe(demo);
  },
);
