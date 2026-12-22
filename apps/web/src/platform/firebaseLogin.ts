import { Tier } from '@clipboard/proto-gen';
import { initializeApp } from 'firebase/app';
import {
  type AuthProvider,
  FacebookAuthProvider,
  getAuth,
  GithubAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  TwitterAuthProvider,
  type User,
} from 'firebase/auth';
import {
  type Login,
  LoginError,
  type LoginErrorReason,
  type LoginProvider,
  type LoginUser,
} from '../client/login';
import type { FirebaseConfig } from '../config';

/*
 * Login with Firebase Authentication (VITE_AUTH_PROVIDER=firebase), the
 * engine's `Login`. Only src/bootstrap.ts loads this module, by a dynamic
 * import() a build without login leaves out, so no Firebase code ships then.
 *
 * - Logging in opens the provider in a pop-up window, never a redirect, so
 *   the tab keeps its device, clipboards and keys (docs/devices.md).
 * - Firebase keeps the login in the browser: it's still there after a
 *   reload, and every tab shares it. A login or logout in another tab, or
 *   Firebase ending the login (the account disabled, say), reaches
 *   `onChange` like this tab's own.
 * - `token()` is the Firebase ID token, renewed by Firebase before every call
 *   that needs it once it's within five minutes of expiring.
 *
 * The API stores no name or email (docs/devices.md): the name the header
 * shows comes from the provider here, and stays in the tab.
 */

/** Each way to log in, as Firebase's provider for it. */
const AUTH_PROVIDERS: Record<LoginProvider, () => AuthProvider> = {
  google: () => new GoogleAuthProvider(),
  github: () => new GithubAuthProvider(),
  microsoft: () => new OAuthProvider('microsoft.com'),
  apple: () => new OAuthProvider('apple.com'),
  facebook: () => new FacebookAuthProvider(),
  twitter: () => new TwitterAuthProvider(),
};

/** Firebase's error codes the person can act on; any other is `failed`. */
const REASONS: Record<string, LoginErrorReason> = {
  'auth/popup-closed-by-user': 'cancelled',
  'auth/cancelled-popup-request': 'cancelled',
  'auth/user-cancelled': 'cancelled',
  'auth/popup-blocked': 'popup-blocked',
  'auth/account-exists-with-different-credential': 'account-exists',
};

/** The name the header shows when the provider gives none. */
const NO_NAME = 'Your account';

/**
 * Why a login failed, as the engine's `LoginError`. Firebase's own message
 * isn't kept: it may hold the person's email.
 */
function loginErrorOf(err: unknown): LoginError {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String(err.code)
      : '';
  return new LoginError(REASONS[code] ?? 'failed');
}

function nameOf(user: User): string {
  const names = [
    user.displayName,
    ...user.providerData.map((p) => p.displayName),
    user.email,
    ...user.providerData.map((p) => p.email),
  ];
  return names.map((n) => n?.trim()).find((n) => !!n) ?? NO_NAME;
}

/**
 * The engine's user for a Firebase user. The tier isn't known here: the API
 * keeps it, and the stream's Limits carry what it allows.
 */
function userOf(user: User | null): LoginUser | null {
  if (user === null) {
    return null;
  }
  return { id: user.uid, name: nameOf(user), tier: Tier.UNKNOWN };
}

function sameUser(a: LoginUser | null, b: LoginUser | null): boolean {
  return a?.id === b?.id && a?.name === b?.name;
}

/**
 * The login for `config`, offering `providers` in that order. Resolves once
 * Firebase has read the login it kept, so `current()` is right from the
 * start and the engine opens its first stream logged in or out as it is.
 */
export async function createFirebaseLogin(
  config: FirebaseConfig,
  providers: readonly LoginProvider[],
): Promise<Login> {
  const auth = getAuth(initializeApp(config));
  // The provider's pages in the browser's language.
  auth.useDeviceLanguage();
  await auth.authStateReady();

  let user = userOf(auth.currentUser);
  const listeners = new Set<() => void>();

  /** Shows `next`: listeners hear of it only when it changed. */
  function show(next: LoginUser | null) {
    if (sameUser(user, next)) {
      return;
    }
    user = next;
    // A copy, so a listener that unsubscribes does not skip the next one.
    for (const fn of [...listeners]) {
      fn();
    }
  }

  // Firebase tells of every change, in this tab or another, and once at once.
  onAuthStateChanged(auth, (u) => show(userOf(u)));

  return {
    available: providers.length > 0,
    providers,
    emailLink: false,
    current: () => user,

    login(provider = providers[0]) {
      if (user !== null) {
        return Promise.resolve();
      }
      if (provider === undefined || !providers.includes(provider)) {
        return Promise.reject(new LoginError('failed'));
      }
      // In this turn, before any await: browsers open a pop-up only inside
      // the click that asked for it. Never signInWithRedirect: leaving the
      // page would end the tab's clipboards and keys.
      return signInWithPopup(auth, AUTH_PROVIDERS[provider]()).then(
        // `current()` says so before this resolves, whenever Firebase tells.
        (credential) => show(userOf(credential.user)),
        (err: unknown) => {
          throw loginErrorOf(err);
        },
      );
    },

    sendLoginLink: () => Promise.reject(new LoginError('failed')),

    async logout() {
      await signOut(auth);
      show(null);
    },

    async token() {
      // Firebase renews a token within five minutes of expiring first. One
      // it can't renew (the account disabled or deleted) rejects, and
      // Firebase ends the login, which `onChange` tells.
      return (await auth.currentUser?.getIdToken()) ?? null;
    },

    onChange(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
