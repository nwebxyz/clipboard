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
 * Why a login didn't finish. `cancelled`: the person closed the pop-up (or
 * opened another), so there's nothing to say. `popup-blocked`: the browser
 * didn't let the pop-up open. `account-exists`: the email logs in another way.
 * `failed`: anything else.
 */
export type LoginErrorReason =
  'cancelled' | 'popup-blocked' | 'account-exists' | 'failed';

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
    current: () => null,
    login: () => Promise.reject(new Error(LOGIN_UNAVAILABLE_MESSAGE)),
    logout: () => Promise.resolve(),
    token: () => Promise.resolve(null),
    onChange: () => () => {},
  };
}
