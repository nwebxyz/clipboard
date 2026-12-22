import type { Tier } from '@clipboard/proto-gen';

export interface LoginUser {
  id: string;
  name: string;
  /**
   * The account's tier, when the login knows it. A real provider doesn't:
   * the API keeps the tier, and the stream's `Limits` carry what it allows.
   * Nothing in the engine or the UI reads it.
   */
  tier: Tier;
}

/**
 * The ways to log in a build can offer (`VITE_LOGIN_PROVIDERS`), in the order
 * the login pop-up lists them by default.
 */
export const LOGIN_PROVIDERS = [
  'google',
  'github',
  'microsoft',
  'apple',
  'facebook',
  'twitter',
] as const;

export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];

/**
 * Every value `VITE_LOGIN_PROVIDERS` takes: the pop-up providers, and
 * `email`, the login pop-up's email field (a sign-in link, no password),
 * always shown under the providers wherever it's listed.
 */
export const LOGIN_METHODS = [...LOGIN_PROVIDERS, 'email'] as const;

export type LoginMethod = (typeof LOGIN_METHODS)[number];

/**
 * The page an email's sign-in link opens (`/login/email`): it finishes the
 * login there, in a tab of its own, so the tab that asked for the link never
 * leaves its page.
 */
export const EMAIL_LINK_PATH = '/login/email';

/**
 * Why a login didn't finish. `cancelled`: the person closed the pop-up (or
 * opened another), so there's nothing to say. `popup-blocked`: the browser
 * didn't let the pop-up open. `account-exists`: the email logs in another way.
 * `invalid-email`: the email for a sign-in link isn't one, or isn't the
 * link's. `too-many-requests`: the provider won't send more links for now.
 * `failed`: anything else.
 */
export type LoginErrorReason =
  | 'cancelled'
  | 'popup-blocked'
  | 'account-exists'
  | 'invalid-email'
  | 'too-many-requests'
  | 'failed';

/** What `Login.login` rejects with when it didn't log in. */
export class LoginError extends Error {
  constructor(readonly reason: LoginErrorReason) {
    super(LOGIN_ERROR_MESSAGES[reason]);
    this.name = 'LoginError';
  }
}

// Fixed text: never what the provider said, which may hold an email.
const LOGIN_ERROR_MESSAGES: Record<LoginErrorReason, string> = {
  cancelled: 'The login was cancelled.',
  'popup-blocked': 'The login pop-up was blocked.',
  'account-exists': 'This email logs in another way.',
  'invalid-email': 'The email is not valid for this login.',
  'too-many-requests': 'Too many sign-in links were asked for.',
  failed: 'The login failed.',
};

/**
 * Login as the engine sees it. The real one wraps a provider such as Firebase;
 * `createAnonymousLogin` is the app with login off.
 */
export interface Login {
  /** Whether this app can log in at all. The UI shows no login control when false. */
  readonly available: boolean;
  /**
   * The ways to log in the pop-up offers, in order. Empty when there's no
   * choice to make: the login goes straight to its one way (the demo's).
   */
  readonly providers: readonly LoginProvider[];
  /**
   * Whether the pop-up offers the email field: a sign-in link sent to the
   * email, opened on the link page (`EMAIL_LINK_PATH`).
   */
  readonly emailLink: boolean;
  /** The logged-in user, or null. */
  current(): LoginUser | null;
  /**
   * Opens the login pop-up, never a redirect, so the tab keeps its device,
   * clipboards and keys. Call it in the click that asked for it, before any
   * await, or the browser may block the pop-up. `provider` is one of
   * `providers` (the first when left out). Resolves once the user is logged
   * in and `current()` says so; rejects with a `LoginError` when not.
   */
  login(provider?: LoginProvider): Promise<void>;
  /**
   * Emails a sign-in link to `email`, when `emailLink`. Resolves once it's
   * sent: the login happens later, on the link page, and reaches this tab
   * as a login in another tab does (`onChange`). Rejects with a
   * `LoginError` when it wasn't sent.
   */
  sendLoginLink(email: string): Promise<void>;
  logout(): Promise<void>;
  /**
   * A token for the API, or null when logged out. A token about to expire is
   * renewed first. Rejects when it can't be had.
   */
  token(): Promise<string | null>;
  /**
   * Calls `fn` when the user logs in or out, including when it happens
   * outside this tab's own `login` and `logout`: in another tab, or when the
   * provider ends the login. Returns the unsubscribe function.
   */
  onChange(fn: () => void): () => void;
}

export const LOGIN_UNAVAILABLE_MESSAGE = 'Login is not available.';

/** Login switched off: nobody is ever logged in. */
export function createAnonymousLogin(): Login {
  return {
    available: false,
    providers: [],
    emailLink: false,
    current: () => null,
    login: () => Promise.reject(new Error(LOGIN_UNAVAILABLE_MESSAGE)),
    sendLoginLink: () => Promise.reject(new Error(LOGIN_UNAVAILABLE_MESSAGE)),
    logout: () => Promise.resolve(),
    token: () => Promise.resolve(null),
    onChange: () => () => {},
  };
}

/**
 * Where the link page stands. `done`: logged in (also by a link used
 * already, opened again where it logged in). `needs-email`: the link was
 * opened in a browser that didn't ask for it, or isn't for the email this
 * browser has (a newer one was asked for, or another account is logged in):
 * ask for the email, then `confirm` it. `expired`: the link can't log in
 * (used, expired, or no link at all, logged out).
 */
export interface EmailLinkFinish {
  readonly state: 'done' | 'needs-email' | 'expired';
  /**
   * Logs in with the link and `email`, trimmed. `expired` when the link
   * can't log in any more; rejects with a `LoginError` otherwise
   * (`invalid-email`: not the link's email).
   */
  confirm(email: string): Promise<'done' | 'expired'>;
}
