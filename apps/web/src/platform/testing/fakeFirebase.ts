/*
 * A stand-in for the parts of `firebase/app` and `firebase/auth` that
 * platform/firebaseLogin.ts uses, for tests that mock those modules with it:
 *
 *   vi.mock('firebase/app', async () =>
 *     (await import('../platform/testing/fakeFirebase')).fakeAppModule);
 *   vi.mock('firebase/auth', async () =>
 *     (await import('../platform/testing/fakeFirebase')).fakeAuthModule);
 *
 * One login is shared by every `getAuth()`, as Firebase shares it between the
 * tabs of a browser: each auth is a tab. A change reaches every tab's
 * listeners a moment later (a microtask), as Firebase tells them. The test
 * drives what Firebase would do on its own: what the next pop-up does, a login
 * or logout in another tab, a token that expires, an account disabled.
 */

/** An account a pop-up logs in as. */
export interface FakeAccount {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  providerData?: { displayName?: string | null; email?: string | null }[];
}

/** What the next pop-up does: log in as `account`, or fail with Firebase's `code`. */
export type PopupOutcome = { account: FakeAccount } | { code: string };

/** A sign-in link Firebase was asked to email (`sendSignInLinkToEmail`). */
export interface SentLink {
  email: string;
  url: string;
  handleCodeInApp: boolean;
}

export interface FakeFirebaseOptions {
  /** Makes an ID token for `account` (the test world's server should know it). */
  issueToken?: (account: FakeAccount) => string;
  /** Firebase's clock for token expiry. */
  now?: () => number;
}

/** Firebase's ID tokens last an hour. */
export const TOKEN_LIFETIME_MS = 60 * 60 * 1000;
/** Firebase renews a token this close to its expiry. */
export const TOKEN_RENEW_BEFORE_MS = 5 * 60 * 1000;

interface FakeUser {
  uid: string;
  displayName: string | null;
  email: string | null;
  providerData: { displayName: string | null; email: string | null }[];
  getIdToken(forceRefresh?: boolean): Promise<string>;
}

type Listener = (user: FakeUser | null) => void;

class FakeAuth {
  readonly listeners = new Set<Listener>();
  languageCode: string | null = null;

  constructor(private readonly fb: FakeFirebase) {}

  get currentUser(): FakeUser | null {
    return this.fb.user();
  }

  authStateReady(): Promise<void> {
    return this.fb.ready;
  }
}

/** A provider, by Firebase's provider ID ('google.com', 'microsoft.com'). */
class FakeProvider {
  constructor(readonly providerId: string) {}
}

export class FakeFirebase {
  /** The options of every `initializeApp`. */
  apps: unknown[] = [];
  /** Every tab's auth, in the order they were made. */
  auths: FakeAuth[] = [];
  /** The provider IDs of every pop-up opened, in order. */
  popups: string[] = [];
  /** The language of each pop-up and email asked for, in order. */
  asked: (string | null)[] = [];
  /** `signInWithRedirect` calls: never, for the app. */
  redirects = 0;
  /** `signOut` calls. */
  signOuts = 0;
  /** ID tokens made: at login and at each renewal. */
  tokensIssued = 0;
  /** What the next pop-up does; then this stays for the one after. */
  nextPopup: PopupOutcome = { account: { uid: 'sam', displayName: 'Sam' } };
  /**
   * While true, a token can't be renewed: the account was disabled or
   * deleted. Firebase then ends the login, in every tab.
   */
  disabled = false;
  /** Resolves when Firebase has read the login it kept. */
  ready: Promise<void> = Promise.resolve();
  /** The sign-in links emailed, in order. */
  sentLinks: SentLink[] = [];
  /** Set: the next `sendSignInLinkToEmail` fails with this code, then it's cleared. */
  nextLinkFailure: string | null = null;
  /** Set: the next `signInWithEmailLink` fails with this code, then it's cleared. */
  nextLinkSignInFailure: string | null = null;
  /** `signInWithEmailLink` calls. */
  linkSignIns = 0;

  /** Each link's one-time code, by code: its email, and whether it was used. */
  private links = new Map<string, { email: string; used: boolean }>();

  private account: FakeAccount | null = null;
  private token: { value: string; expiresAt: number } | null = null;
  private current: FakeUser | null = null;
  private opts: Required<FakeFirebaseOptions> = defaults();

  /** Back to no login and nothing recorded. */
  reset(opts: FakeFirebaseOptions = {}, kept: FakeAccount | null = null) {
    this.apps = [];
    this.auths = [];
    this.popups = [];
    this.asked = [];
    this.redirects = 0;
    this.signOuts = 0;
    this.tokensIssued = 0;
    this.nextPopup = { account: { uid: 'sam', displayName: 'Sam' } };
    this.disabled = false;
    this.ready = Promise.resolve();
    this.sentLinks = [];
    this.nextLinkFailure = null;
    this.nextLinkSignInFailure = null;
    this.linkSignIns = 0;
    this.links = new Map();
    this.opts = { ...defaults(), ...opts };
    this.setAccount(kept, false);
  }

  /** The account logged in now, as Firebase keeps it. */
  get loggedIn(): FakeAccount | null {
    return this.account;
  }

  /** The ID token Firebase holds now, if any. */
  get currentToken(): string | null {
    return this.token?.value ?? null;
  }

  user(): FakeUser | null {
    return this.current;
  }

  /** Another tab logged in as `account`. */
  signInElsewhere(account: FakeAccount) {
    this.setAccount(account, true);
  }

  /** Another tab logged out, or Firebase ended the login. */
  signOutElsewhere() {
    this.setAccount(null, true);
  }

  /** The held token expires now: the next `getIdToken()` renews it. */
  expireToken() {
    if (this.token) {
      this.token = { ...this.token, expiresAt: this.opts.now() };
    }
  }

  initializeApp(options: unknown) {
    this.apps.push(options);
    return { options };
  }

  getAuth(): FakeAuth {
    const auth = new FakeAuth(this);
    this.auths.push(auth);
    return auth;
  }

  onAuthStateChanged(auth: FakeAuth, fn: Listener): () => void {
    auth.listeners.add(fn);
    // Firebase tells a new listener of the login as it is, a moment later.
    void Promise.resolve().then(() => {
      if (auth.listeners.has(fn)) {
        fn(this.current);
      }
    });
    return () => auth.listeners.delete(fn);
  }

  signInWithPopup(auth: FakeAuth, provider: FakeProvider) {
    this.asked.push(auth.languageCode);
    // Recorded at once: a pop-up opens only in the click's turn.
    this.popups.push(provider.providerId);
    const outcome = this.nextPopup;
    return Promise.resolve().then(() => {
      if ('code' in outcome) {
        throw firebaseError(outcome.code);
      }
      this.setAccount(outcome.account, true);
      return { user: this.current };
    });
  }

  sendSignInLinkToEmail(
    auth: FakeAuth,
    email: string,
    settings: { url: string; handleCodeInApp?: boolean },
  ) {
    this.asked.push(auth.languageCode);
    const failure = this.nextLinkFailure;
    this.nextLinkFailure = null;
    if (failure !== null) {
      return Promise.reject(firebaseError(failure));
    }
    this.sentLinks.push({
      email,
      url: settings.url,
      handleCodeInApp: settings.handleCodeInApp ?? false,
    });
    this.links.set(`code-${this.links.size + 1}`, { email, used: false });
    return Promise.resolve();
  }

  /**
   * The link in the last email sent to `email`, as the page it opens sees
   * it: the continue URL with Firebase's query.
   */
  linkFor(email: string): string {
    const sent = this.sentLinks.findLastIndex((l) => l.email === email);
    if (sent < 0) {
      throw new Error(`No link was sent to ${email}`);
    }
    const code = [...this.links.keys()][sent];
    return `${this.sentLinks[sent]!.url}?apiKey=key&oobCode=${code}&mode=signIn&lang=en`;
  }

  isSignInWithEmailLink(_auth: FakeAuth, href: string): boolean {
    const query = new URL(href).searchParams;
    return query.get('mode') === 'signIn' && query.has('oobCode');
  }

  signInWithEmailLink(_auth: FakeAuth, email: string, href: string) {
    this.linkSignIns++;
    const code = new URL(href).searchParams.get('oobCode') ?? '';
    const link = this.links.get(code);
    const failure = this.nextLinkSignInFailure;
    this.nextLinkSignInFailure = null;
    return Promise.resolve().then(() => {
      if (failure !== null) {
        throw firebaseError(failure);
      }
      if (link === undefined || link.used) {
        throw firebaseError('auth/invalid-action-code');
      }
      if (link.email.toLowerCase() !== email.toLowerCase()) {
        throw firebaseError('auth/invalid-email');
      }
      link.used = true;
      this.setAccount({ uid: `email-${link.email}`, email: link.email }, true);
      return { user: this.current };
    });
  }

  signInWithRedirect() {
    this.redirects++;
    return Promise.reject(firebaseError('auth/operation-not-supported'));
  }

  signOut() {
    this.signOuts++;
    this.setAccount(null, true);
    return Promise.resolve();
  }

  private setAccount(account: FakeAccount | null, tell: boolean) {
    this.account = account;
    this.token = null;
    this.current = account === null ? null : this.userFor(account);
    if (account !== null) {
      this.renew(account);
    }
    if (!tell) {
      return;
    }
    const user = this.current;
    void Promise.resolve().then(() => {
      for (const auth of this.auths) {
        for (const fn of [...auth.listeners]) {
          fn(user);
        }
      }
    });
  }

  private renew(account: FakeAccount): string {
    const value = this.opts.issueToken(account);
    this.tokensIssued++;
    this.token = { value, expiresAt: this.opts.now() + TOKEN_LIFETIME_MS };
    return value;
  }

  private userFor(account: FakeAccount): FakeUser {
    const providerData = (account.providerData ?? []).map((p) => ({
      displayName: p.displayName ?? null,
      email: p.email ?? null,
    }));
    return {
      uid: account.uid,
      displayName: account.displayName ?? null,
      email: account.email ?? null,
      providerData,
      getIdToken: async (forceRefresh = false) => {
        if (this.account?.uid !== account.uid) {
          throw firebaseError('auth/user-token-expired');
        }
        const held = this.token;
        if (
          !forceRefresh &&
          held !== null &&
          this.opts.now() < held.expiresAt - TOKEN_RENEW_BEFORE_MS
        ) {
          return held.value;
        }
        if (this.disabled) {
          // Firebase can't renew it, and ends the login.
          this.setAccount(null, true);
          throw firebaseError('auth/user-disabled');
        }
        return this.renew(account);
      },
    };
  }
}

function defaults(): Required<FakeFirebaseOptions> {
  let n = 0;
  return {
    issueToken: (account) => `token-${account.uid}-${++n}`,
    now: () => Date.now(),
  };
}

/** An error the way Firebase's look to code that reads them: a `code`. */
function firebaseError(code: string): Error & { code: string } {
  return Object.assign(new Error(`Firebase: (${code}).`), { code });
}

/** The fake every mocked module goes to. `reset()` it before each test. */
export const firebase = new FakeFirebase();

export const fakeAppModule = {
  initializeApp: (options: unknown) => firebase.initializeApp(options),
};

export const fakeAuthModule = {
  getAuth: () => firebase.getAuth(),
  onAuthStateChanged: (auth: FakeAuth, fn: Listener) =>
    firebase.onAuthStateChanged(auth, fn),
  signInWithPopup: (auth: FakeAuth, provider: FakeProvider) =>
    firebase.signInWithPopup(auth, provider),
  signInWithRedirect: () => firebase.signInWithRedirect(),
  sendSignInLinkToEmail: (
    auth: FakeAuth,
    email: string,
    settings: { url: string; handleCodeInApp?: boolean },
  ) => firebase.sendSignInLinkToEmail(auth, email, settings),
  isSignInWithEmailLink: (auth: FakeAuth, href: string) =>
    firebase.isSignInWithEmailLink(auth, href),
  signInWithEmailLink: (auth: FakeAuth, email: string, href: string) =>
    firebase.signInWithEmailLink(auth, email, href),
  signOut: () => firebase.signOut(),
  GoogleAuthProvider: class extends FakeProvider {
    constructor() {
      super('google.com');
    }
  },
  GithubAuthProvider: class extends FakeProvider {
    constructor() {
      super('github.com');
    }
  },
  FacebookAuthProvider: class extends FakeProvider {
    constructor() {
      super('facebook.com');
    }
  },
  TwitterAuthProvider: class extends FakeProvider {
    constructor() {
      super('twitter.com');
    }
  },
  OAuthProvider: FakeProvider,
};
