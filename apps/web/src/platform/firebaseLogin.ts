import { Tier } from '@clipboard/proto-gen';
import { initializeApp } from 'firebase/app';
import {
  type AuthProvider,
  FacebookAuthProvider,
  getAuth,
  GithubAuthProvider,
  GoogleAuthProvider,
  isSignInWithEmailLink,
  OAuthProvider,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
  signOut,
  TwitterAuthProvider,
  type User,
} from 'firebase/auth';
import {
  EMAIL_LINK_PATH,
  type EmailLinkFinish,
  type Login,
  LoginError,
  type LoginErrorReason,
  type LoginProvider,
  type LoginUser,
} from '../client/login';
import type { FirebaseConfig } from '../config';
import type { Language } from '../i18n/languages';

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
 * - With the email login, `sendLoginLink` has Firebase email a sign-in
 *   link to the link page (`EMAIL_LINK_PATH`), and keeps the email in the
 *   page's storage for it. The link page (`finishEmailLink`) logs in in its
 *   own tab, and the tab that asked hears of it as a login in another tab:
 *   it never leaves its page.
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
  'auth/invalid-email': 'invalid-email',
  'auth/missing-email': 'invalid-email',
  'auth/too-many-requests': 'too-many-requests',
  'auth/quota-exceeded': 'too-many-requests',
};

/** Firebase's codes for a sign-in link that can't log in any more. */
const LINK_EXPIRED = new Set([
  'auth/invalid-action-code',
  'auth/expired-action-code',
]);

/** The page's storage (`localStorage`): where the email waits for its link. */
export type EmailStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** What the email login needs from the page. */
export interface EmailLinkOptions {
  /** The page's origin: the link opens `EMAIL_LINK_PATH` there. */
  origin: string;
  storage: EmailStorage;
}

/**
 * Where the email a link was sent to waits, so the link page in this
 * browser logs in without asking for it again. Only in this browser.
 */
export const EMAIL_FOR_SIGN_IN_KEY = 'clipboard.now emailForSignIn';

// Storage may be off (a blocked or private page): then the link page asks.
function keepEmail(storage: EmailStorage, email: string) {
  try {
    storage.setItem(EMAIL_FOR_SIGN_IN_KEY, email);
  } catch {
    // The link page asks for the email instead.
  }
}

function keptEmail(storage: EmailStorage): string | null {
  try {
    return storage.getItem(EMAIL_FOR_SIGN_IN_KEY);
  } catch {
    return null;
  }
}

function forgetEmail(storage: EmailStorage) {
  try {
    storage.removeItem(EMAIL_FOR_SIGN_IN_KEY);
  } catch {
    // Nothing kept, or nothing to do about it.
  }
}

/**
 * Why a login failed, as the engine's `LoginError`. Firebase's own message
 * isn't kept: it may hold the person's email.
 */
function loginErrorOf(err: unknown): LoginError {
  return new LoginError(REASONS[codeOf(err)] ?? 'failed');
}

function codeOf(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String(err.code)
    : '';
}

/** Empty when the provider gives none: the header has words for that. */
function nameOf(user: User): string {
  const names = [
    user.displayName,
    ...user.providerData.map((p) => p.displayName),
    user.email,
    ...user.providerData.map((p) => p.email),
  ];
  return names.map((n) => n?.trim()).find((n) => !!n) ?? '';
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

/** Firebase for `config`, once it has read the login it kept. */
async function startAuth(config: FirebaseConfig) {
  const auth = getAuth(initializeApp(config));
  await auth.authStateReady();
  return auth;
}

/** The app's Chinese is Simplified, its Portuguese Brazil's: Google goes by region. */
function languageCodeOf(language: Language): string {
  return { zh: 'zh-CN', pt: 'pt-BR' }[language as string] ?? language;
}

/**
 * The login for `config`, offering `providers` in that order, and the email
 * field with `email`. The provider's pages and the emails are in the app's
 * `language` as each is asked for. Resolves once Firebase has read the login
 * it kept, so `current()` is right from the start and the engine opens its
 * first stream logged in or out as it is.
 */
export async function createFirebaseLogin(
  config: FirebaseConfig,
  providers: readonly LoginProvider[],
  language: () => Language,
  email?: EmailLinkOptions,
): Promise<Login> {
  const auth = await startAuth(config);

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
    available: providers.length > 0 || email !== undefined,
    providers,
    emailLink: email !== undefined,
    current: () => user,

    login(provider = providers[0]) {
      if (user !== null) {
        return Promise.resolve();
      }
      if (provider === undefined || !providers.includes(provider)) {
        return Promise.reject(new LoginError('failed'));
      }
      auth.languageCode = languageCodeOf(language());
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

    async sendLoginLink(address) {
      if (email === undefined) {
        throw new LoginError('failed');
      }
      const to = address.trim();
      auth.languageCode = languageCodeOf(language());
      try {
        await sendSignInLinkToEmail(auth, to, {
          url: `${email.origin}${EMAIL_LINK_PATH}`,
          // The link opens the app's page, which finishes the login.
          handleCodeInApp: true,
        });
      } catch (err) {
        throw loginErrorOf(err);
      }
      keepEmail(email.storage, to);
    },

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

/**
 * The link page: finishes the login the sign-in link at `href` is for, with
 * the email kept in `storage` when this browser asked for it. Only
 * `href`s that are a sign-in link are tried, each once: a reload after it
 * is `done` (logged in) or `expired`. The login it makes reaches every tab of
 * this browser, the one that asked included. Rejects when the link couldn't
 * be tried (the network, say): it isn't used, so a reload tries it again.
 */
export async function finishEmailLink(
  config: FirebaseConfig,
  href: string,
  storage: EmailStorage,
): Promise<EmailLinkFinish> {
  const auth = await startAuth(config);
  if (!isSignInWithEmailLink(auth, href)) {
    const state = auth.currentUser === null ? 'expired' : 'done';
    return { state, confirm: () => Promise.resolve(state) };
  }

  let finished: Promise<'done' | 'expired'> | undefined;
  const confirm = async (address: string): Promise<'done' | 'expired'> => {
    // Once logged in with the link, it's used: done is done.
    if (finished !== undefined) {
      return finished;
    }
    try {
      await signInWithEmailLink(auth, address.trim(), href);
    } catch (err) {
      if (LINK_EXPIRED.has(codeOf(err))) {
        return 'expired';
      }
      throw loginErrorOf(err);
    }
    forgetEmail(storage);
    finished = Promise.resolve('done');
    return 'done';
  };

  // The email to try: the one this browser asked with, or else the login's
  // own (a link opened again where it logged in, its email forgotten).
  const email = keptEmail(storage) ?? auth.currentUser?.email ?? null;
  if (email === null) {
    return { state: 'needs-email', confirm };
  }
  try {
    const state = await confirm(email);
    // Used already, and this browser is logged in: done.
    return {
      state: state === 'expired' && auth.currentUser !== null ? 'done' : state,
      confirm,
    };
  } catch (err) {
    // Not the link's email (asked for again since, or another account's):
    // the person says. Anything else didn't go through: the page says so,
    // and a reload tries the link again.
    if (err instanceof LoginError && err.reason === 'invalid-email') {
      return { state: 'needs-email', confirm };
    }
    throw err;
  }
}
