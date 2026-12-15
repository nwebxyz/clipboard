/**
 * Build-time configuration, read once from `VITE_*` env vars. The web app never
 * fetches its configuration from the API.
 */

export type ApiTarget =
  | { kind: 'mock' }
  /**
   * The API's base URL, with no trailing slash. A same-origin path (`/` or
   * `/api`) stays a path when it's read without the page's origin, as the
   * build's check does; in the page it's resolved against the page's origin.
   */
  | { kind: 'url'; url: string };

export interface AppConfig {
  api: ApiTarget;
  /** Source code link for the header and footer. Undefined hides it. */
  githubUrl?: string;
  /**
   * The Contact link in the header and footer is `mailto:` this address.
   * Undefined hides it.
   */
  contactEmail?: string;
  authProvider: 'none' | 'firebase';
}

const DEFAULT_GITHUB_URL = 'https://github.com/nwebxyz/clipboard';

// Constant messages: a bad value is never echoed back, in case it holds a secret.
const BUILD_NEEDS_API_URL =
  'VITE_API_URL is required for a build. Set it to your API\'s URL, or to "mock" for a demo.';
const BAD_API_URL =
  'VITE_API_URL must be "mock", an absolute http(s) URL such as https://api.example.com, or a path on the web app\'s own origin such as /api.';

/** Stands in for the page's origin when there's no page (the build's check). */
const NO_PAGE_ORIGIN = 'https://page.invalid';

/**
 * A path on the page's origin: resolved against `origin` when given, else
 * kept as a path. Refused if it would leave that origin (`//host`, `/\host`).
 */
function readSameOriginPath(value: string, origin: string | undefined): string {
  let base: URL;
  let resolved: URL;
  try {
    base = new URL(origin ?? NO_PAGE_ORIGIN);
    resolved = new URL(value, base);
  } catch {
    throw new Error(BAD_API_URL);
  }
  if (resolved.origin !== base.origin) throw new Error(BAD_API_URL);
  const path = resolved.pathname.replace(/\/+$/, '');
  if (origin === undefined) return path || '/';
  return `${resolved.origin}${path}`;
}

/**
 * `VITE_API_URL` as the app reads it: trimmed, and empty when unset, so
 * unset, empty and whitespace-only all mean "not set", and " mock" is the
 * demo. The build defines `import.meta.env.VITE_API_URL` as this value
 * (vite.config.ts), so the demo it leaves out or keeps (src/bootstrap.ts) is
 * the one the page would run.
 */
export function readApiUrlEnv(raw: string | undefined): string {
  return raw?.trim() ?? '';
}

function readApiTarget(
  raw: string | undefined,
  mode: 'dev' | 'build',
  origin: string | undefined,
): ApiTarget {
  const value = readApiUrlEnv(raw);
  if (value === '') {
    if (mode === 'build') throw new Error(BUILD_NEEDS_API_URL);
    return { kind: 'mock' };
  }
  if (value === 'mock') return { kind: 'mock' };
  // A base URL carries no query or fragment: method paths go after it.
  if (value.includes('?') || value.includes('#')) throw new Error(BAD_API_URL);
  if (value.startsWith('/')) {
    return { kind: 'url', url: readSameOriginPath(value, origin) };
  }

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
 * (to a URL, or to `mock` for a demo) and fails otherwise. It may be a path on
 * the page's own origin (`/`, `/api`), so one build works behind any hostname:
 * the page passes its `origin` to have it resolved there.
 */
export function readConfig(
  env: Record<string, string | undefined>,
  mode: 'dev' | 'build',
  origin?: string,
): AppConfig {
  const githubUrl =
    env['VITE_GITHUB_URL'] === undefined
      ? DEFAULT_GITHUB_URL
      : env['VITE_GITHUB_URL'].trim() || undefined;
  return {
    api: readApiTarget(env['VITE_API_URL'], mode, origin),
    githubUrl,
    contactEmail: env['VITE_CONTACT_EMAIL']?.trim() || undefined,
    authProvider:
      env['VITE_AUTH_PROVIDER']?.trim() === 'firebase' ? 'firebase' : 'none',
  };
}
