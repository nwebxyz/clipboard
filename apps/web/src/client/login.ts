import type { Tier } from '@clipboard/proto-gen';

export interface LoginUser {
  id: string;
  name: string;
  tier: Tier;
}

/**
 * Login as the engine sees it. The real one wraps a provider such as Firebase;
 * `createAnonymousLogin` is the app with login off.
 */
export interface Login {
  /** Whether this app can log in at all. The UI shows no login control when false. */
  readonly available: boolean;
  /** The logged-in user, or null. */
  current(): LoginUser | null;
  /** Opens the login pop-up. Resolves once the user is logged in. */
  login(): Promise<void>;
  logout(): Promise<void>;
  /** A token for the API, or null when logged out. Rejects when it can't be had. */
  token(): Promise<string | null>;
  /** Calls `fn` when the user logs in or out. Returns the unsubscribe function. */
  onChange(fn: () => void): () => void;
}

export const LOGIN_UNAVAILABLE_MESSAGE = 'Login is not available.';

/** Login switched off: nobody is ever logged in. */
export function createAnonymousLogin(): Login {
  return {
    available: false,
    current: () => null,
    login: () => Promise.reject(new Error(LOGIN_UNAVAILABLE_MESSAGE)),
    logout: () => Promise.resolve(),
    token: () => Promise.resolve(null),
    onChange: () => () => {},
  };
}
