import {
  LOGIN_METHODS,
  type LoginMethod,
  type LoginProvider,
} from './client/login';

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
   * The address on the Contact page. Undefined: no Contact page, and no link
   * to it in the header and footer.
   */
  contactEmail?: string;
  /**
   * The origin the app is served from (`https://clipboard.now`), with no
   * trailing slash: what search engines and link previews are told.
   * Undefined: they're told no address, and there's no sitemap.
   */
  siteUrl?: string;
  /** Whether the build writes the pages' HTML (`src/prerender.tsx`). */
  prerender?: boolean;
  auth: AuthConfig;
}

/** The Firebase web app's values (`VITE_FIREBASE_*`). None of them is a secret. */
export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
}

/**
 * Login: Firebase only when `VITE_AUTH_PROVIDER=firebase` and every
 * `VITE_FIREBASE_*` value is set. Otherwise none, and the app is
 * anonymous-only; `missing` names the values it lacked when Firebase was
 * asked for.
 */
export type AuthConfig =
  | { provider: 'none'; missing?: readonly string[] }
  | {
      provider: 'firebase';
      firebase: FirebaseConfig;
      /**
       * The pop-up providers the login pop-up offers (`VITE_LOGIN_PROVIDERS`),
       * in order.
       */
      providers: readonly LoginProvider[];
      /**
       * Whether `VITE_LOGIN_PROVIDERS` lists `email`: the pop-up's email
       * field, under the providers.
       */
      emailLink: boolean;
    };

/** Firebase's values, by the env var each comes from. */
const FIREBASE_VARS = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  appId: 'VITE_FIREBASE_APP_ID',
} as const satisfies Record<keyof FirebaseConfig, string>;

/** The ways to log in when `VITE_LOGIN_PROVIDERS` is unset or empty. */
const DEFAULT_LOGIN_PROVIDERS: readonly LoginProvider[] = ['google'];

const DEFAULT_GITHUB_URL = 'https://github.com/nwebxyz/clipboard';
const DEFAULT_CONTACT_EMAIL = 'hello@clipboard.now';

// Constant messages: a bad value is never echoed back, in case it holds a secret.
const BUILD_NEEDS_API_URL =
  'VITE_API_URL is required for a build. Set it to your API\'s URL, or to "mock" for a demo.';
const BAD_API_URL =
  'VITE_API_URL must be "mock", an absolute http(s) URL such as https://api.example.com, or a path on the web app\'s own origin such as /api.';
const BAD_SITE_URL =
  'VITE_SITE_URL must be the http(s) origin the web app is served from, such as https://clip.example.com, with no path.';
const BAD_PRERENDER = 'VITE_PRERENDER must be "true" or "false".';
const BAD_LOGIN_PROVIDERS = `VITE_LOGIN_PROVIDERS must list ways to log in, separated by commas, from: ${LOGIN_METHODS.join(', ')}.`;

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
  if (resolved.origin !== base.origin) {
    throw new Error(BAD_API_URL);
  }
  const path = resolved.pathname.replace(/\/+$/, '');
  if (origin === undefined) {
    return path || '/';
  }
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
    if (mode === 'build') {
      throw new Error(BUILD_NEEDS_API_URL);
    }
    return { kind: 'mock' };
  }
  if (value === 'mock') {
    return { kind: 'mock' };
  }
  // A base URL carries no query or fragment: method paths go after it.
  if (value.includes('?') || value.includes('#')) {
    throw new Error(BAD_API_URL);
  }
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

/** `VITE_SITE_URL`: an origin, since the app is served from its root. */
function readSiteUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim() ?? '';
  if (value === '') {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(BAD_SITE_URL);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.href !== `${parsed.origin}/`
  ) {
    throw new Error(BAD_SITE_URL);
  }
  return parsed.origin;
}

/** `VITE_PRERENDER`: a typo fails the build, or the pages would ship empty. */
function readPrerender(raw: string | undefined): boolean {
  const value = raw?.trim() ?? '';
  if (value !== '' && value !== 'true' && value !== 'false') {
    throw new Error(BAD_PRERENDER);
  }
  return value === 'true';
}

function isLoginMethod(value: string): value is LoginMethod {
  return (LOGIN_METHODS as readonly string[]).includes(value);
}

/**
 * `VITE_LOGIN_PROVIDERS`: a comma-separated list, in the order the pop-up
 * shows it, repeats dropped. `email` is the email field, which goes under
 * the providers wherever it's listed. Unset or empty: Google. A name that
 * isn't a way to log in fails the build.
 */
function readLoginProviders(
  raw: string | undefined,
): Pick<
  Extract<AuthConfig, { provider: 'firebase' }>,
  'providers' | 'emailLink'
> {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) {
    return { providers: [...DEFAULT_LOGIN_PROVIDERS], emailLink: false };
  }
  const providers: LoginProvider[] = [];
  let emailLink = false;
  for (const name of names) {
    if (!isLoginMethod(name)) {
      throw new Error(BAD_LOGIN_PROVIDERS);
    }
    if (name === 'email') {
      emailLink = true;
    } else if (!providers.includes(name)) {
      providers.push(name);
    }
  }
  return { providers, emailLink };
}

function readAuth(env: Record<string, string | undefined>): AuthConfig {
  if (env['VITE_AUTH_PROVIDER']?.trim() !== 'firebase') {
    return { provider: 'none' };
  }
  const firebase: Partial<FirebaseConfig> = {};
  const missing: string[] = [];
  for (const [key, name] of Object.entries(FIREBASE_VARS) as [
    keyof FirebaseConfig,
    string,
  ][]) {
    const value = env[name]?.trim();
    if (value) {
      firebase[key] = value;
    } else {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    return { provider: 'none', missing };
  }
  return {
    provider: 'firebase',
    firebase: firebase as FirebaseConfig,
    ...readLoginProviders(env['VITE_LOGIN_PROVIDERS']),
  };
}

/**
 * A warning for login asked for but left off (`missing` set), naming the
 * env vars it lacked, never a value; undefined otherwise.
 */
export function authWarning(auth: AuthConfig): string | undefined {
  if (auth.provider !== 'none' || auth.missing === undefined) {
    return undefined;
  }
  return `VITE_AUTH_PROVIDER=firebase needs ${auth.missing.join(', ')}: login is off, and the web app runs anonymous-only.`;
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
  const contactEmail =
    env['VITE_CONTACT_EMAIL'] === undefined
      ? DEFAULT_CONTACT_EMAIL
      : env['VITE_CONTACT_EMAIL'].trim() || undefined;
  return {
    api: readApiTarget(env['VITE_API_URL'], mode, origin),
    githubUrl,
    contactEmail,
    siteUrl: readSiteUrl(env['VITE_SITE_URL']),
    prerender: readPrerender(env['VITE_PRERENDER']),
    auth: readAuth(env),
  };
}
