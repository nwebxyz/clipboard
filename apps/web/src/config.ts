/**
 * Build-time configuration, read once from `VITE_*` env vars. The web app never
 * fetches its configuration from the API.
 */

export type ApiTarget = { kind: 'mock' } | { kind: 'url'; url: string };

export interface AppConfig {
  api: ApiTarget;
  /** Source code link for the header and footer. Undefined hides it. */
  githubUrl?: string;
  authProvider: 'none' | 'firebase';
}

const DEFAULT_GITHUB_URL = 'https://github.com/nwebxyz/clipboard';

// Constant messages: a bad value is never echoed back, in case it holds a secret.
const BUILD_NEEDS_API_URL =
  'VITE_API_URL is required for a build. Set it to your API\'s URL, or to "mock" for a demo.';
const BAD_API_URL =
  'VITE_API_URL must be "mock" or an absolute http(s) URL, such as https://api.example.com.';

function readApiTarget(
  raw: string | undefined,
  mode: 'dev' | 'build',
): ApiTarget {
  // Unset, empty and whitespace-only all mean "not set".
  const value = raw?.trim() ?? '';
  if (value === '') {
    if (mode === 'build') throw new Error(BUILD_NEEDS_API_URL);
    return { kind: 'mock' };
  }
  if (value === 'mock') return { kind: 'mock' };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(BAD_API_URL);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.hostname === ''
  ) {
    throw new Error(BAD_API_URL);
  }
  return { kind: 'url', url: value.replace(/\/+$/, '') };
}

/**
 * `VITE_API_URL` unset in dev selects the in-browser mock; a build needs it set
 * (to a URL, or to `mock` for a demo) and fails otherwise.
 */
export function readConfig(
  env: Record<string, string | undefined>,
  mode: 'dev' | 'build',
): AppConfig {
  const githubUrl =
    env['VITE_GITHUB_URL'] === undefined
      ? DEFAULT_GITHUB_URL
      : env['VITE_GITHUB_URL'].trim() || undefined;
  return {
    api: readApiTarget(env['VITE_API_URL'], mode),
    githubUrl,
    authProvider:
      env['VITE_AUTH_PROVIDER']?.trim() === 'firebase' ? 'firebase' : 'none',
  };
}
