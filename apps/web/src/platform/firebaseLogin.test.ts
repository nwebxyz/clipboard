import { Tier } from '@clipboard/proto-gen';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  LOGIN_PROVIDERS,
  LoginError,
  type LoginProvider,
} from '../client/login';
import type { FirebaseConfig } from '../config';
import type { Language } from '../i18n/languages';
import {
  createFirebaseLogin,
  EMAIL_FOR_SIGN_IN_KEY,
  type EmailStorage,
  finishEmailLink,
} from './firebaseLogin';
import { firebase } from './testing/fakeFirebase';

vi.mock(
  'firebase/app',
  async () => (await import('./testing/fakeFirebase')).fakeAppModule,
);
vi.mock(
  'firebase/auth',
  async () => (await import('./testing/fakeFirebase')).fakeAuthModule,
);

/*
 * The Firebase login (platform/firebaseLogin.ts) over a fake of the Firebase
 * SDK: a pop-up, never a redirect; the user Firebase keeps; the ID token,
 * renewed before it expires; changes in other tabs.
 */

const CONFIG: FirebaseConfig = {
  apiKey: 'key',
  authDomain: 'example.firebaseapp.com',
  projectId: 'example',
  appId: '1:2:web:3',
};

const SAM = { uid: 'sam', displayName: 'Sam' };

const english = () => 'en' as const;

/** Lets Firebase's listeners hear of a change, as they do a moment later. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => firebase.reset());

describe('createFirebaseLogin', () => {
  test('starts Firebase with the config, once it has read the login it kept', async () => {
    let read!: () => void;
    firebase.ready = new Promise<void>((resolve) => (read = resolve));
    let made = false;
    const making = createFirebaseLogin(CONFIG, ['google'], english).then(
      (login) => {
        made = true;
        return login;
      },
    );
    await settle();
    expect(made).toBe(false);
    read();
    const login = await making;
    expect(firebase.apps).toEqual([CONFIG]);
    expect(login.available).toBe(true);
    expect(login.providers).toEqual(['google']);
    expect(login.current()).toBeNull();
  });

  test('a login Firebase kept from an earlier visit is there from the start', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    expect(login.current()).toEqual({
      id: 'sam',
      name: 'Sam',
      tier: Tier.UNKNOWN,
    });
    const fn = vi.fn();
    login.onChange(fn);
    await settle();
    // Firebase telling a new listener of the login as it is changes nothing.
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('logging in', () => {
  test('opens the pop-up in the caller’s turn, never a redirect, and resolves logged in', async () => {
    const login = await createFirebaseLogin(
      CONFIG,
      ['google', 'github'],
      english,
    );
    const fn = vi.fn();
    login.onChange(fn);
    const loggingIn = login.login('github');
    // Opened before any await: the browser allows a pop-up only in the click.
    expect(firebase.popups).toEqual(['github.com']);
    await loggingIn;
    expect(login.current()).toMatchObject({ id: 'sam', name: 'Sam' });
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(firebase.redirects).toBe(0);
  });

  test('with no provider named: the first one offered', async () => {
    const login = await createFirebaseLogin(
      CONFIG,
      ['microsoft', 'google'],
      english,
    );
    await login.login();
    expect(firebase.popups).toEqual(['microsoft.com']);
  });

  test.each<[LoginProvider, string]>([
    ['google', 'google.com'],
    ['github', 'github.com'],
    ['microsoft', 'microsoft.com'],
    ['apple', 'apple.com'],
    ['facebook', 'facebook.com'],
    ['twitter', 'twitter.com'],
  ])('%s opens Firebase’s %s provider', async (provider, providerId) => {
    const login = await createFirebaseLogin(CONFIG, LOGIN_PROVIDERS, english);
    await login.login(provider);
    expect(firebase.popups).toEqual([providerId]);
  });

  test('a way to log in the build doesn’t offer: refused, with no pop-up', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    await expect(login.login('github')).rejects.toBeInstanceOf(LoginError);
    expect(firebase.popups).toEqual([]);
  });

  test('already logged in: nothing opens', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    await login.login();
    expect(firebase.popups).toEqual([]);
  });

  test.each([
    ['auth/popup-closed-by-user', 'cancelled'],
    ['auth/cancelled-popup-request', 'cancelled'],
    ['auth/user-cancelled', 'cancelled'],
    ['auth/popup-blocked', 'popup-blocked'],
    ['auth/account-exists-with-different-credential', 'account-exists'],
    ['auth/network-request-failed', 'failed'],
    ['auth/internal-error', 'failed'],
  ])(
    'a pop-up that fails with %s: a LoginError (%s), still logged out',
    async (code, reason) => {
      const login = await createFirebaseLogin(CONFIG, ['google'], english);
      firebase.nextPopup = { code };
      const err: unknown = await login.login().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginError);
      expect((err as LoginError).reason).toBe(reason);
      // Firebase's own message may hold an email: not kept.
      expect((err as LoginError).message).not.toContain('auth/');
      expect(login.current()).toBeNull();
    },
  );

  test('the name is the provider’s display name, else its email, else a stand-in', async () => {
    const nameAfter = async (
      account: Parameters<typeof firebase.signInElsewhere>[0],
    ) => {
      firebase.reset();
      firebase.nextPopup = { account };
      const login = await createFirebaseLogin(CONFIG, ['google'], english);
      await login.login();
      return login.current()?.name;
    };
    expect(await nameAfter({ uid: 'a', displayName: ' Sam Lee ' })).toBe(
      'Sam Lee',
    );
    expect(
      await nameAfter({
        uid: 'a',
        displayName: null,
        providerData: [{ displayName: 'Sam' }],
      }),
    ).toBe('Sam');
    expect(await nameAfter({ uid: 'a', email: 'sam@example.test' })).toBe(
      'sam@example.test',
    );
    expect(await nameAfter({ uid: 'a' })).toBe('');
  });
});

describe('logging out', () => {
  test('signs out of Firebase, and resolves logged out', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const fn = vi.fn();
    login.onChange(fn);
    await login.logout();
    expect(firebase.signOuts).toBe(1);
    expect(login.current()).toBeNull();
    await expect(login.token()).resolves.toBeNull();
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('the token', () => {
  test('none when logged out', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    await expect(login.token()).resolves.toBeNull();
  });

  test('Firebase’s ID token, the same one while it’s fresh', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const first = await login.token();
    expect(first).toBe(firebase.currentToken);
    await expect(login.token()).resolves.toBe(first);
    expect(firebase.tokensIssued).toBe(1);
  });

  test('renewed before it goes, once it has expired', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const first = await login.token();
    firebase.expireToken();
    const second = await login.token();
    expect(second).not.toBe(first);
    expect(second).toBe(firebase.currentToken);
    expect(firebase.tokensIssued).toBe(2);
  });

  test('one Firebase can’t renew (the account disabled): rejects, and the login ends', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const fn = vi.fn();
    login.onChange(fn);
    firebase.disabled = true;
    firebase.expireToken();
    await expect(login.token()).rejects.toMatchObject({
      code: 'auth/user-disabled',
    });
    await settle();
    expect(login.current()).toBeNull();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('another tab', () => {
  test('a login or logout there reaches onChange here', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const fn = vi.fn();
    const unsubscribe = login.onChange(fn);
    firebase.signInElsewhere(SAM);
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(login.current()?.id).toBe('sam');
    firebase.signOutElsewhere();
    await settle();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(login.current()).toBeNull();
    unsubscribe();
    firebase.signInElsewhere(SAM);
    await settle();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

/** The page's localStorage, in memory. */
function memoryStorage(): EmailStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const ORIGIN = 'https://app.example';

test('the provider’s pages and the emails are in the app’s language as it is then', async () => {
  let language: Language = 'vi';
  const login = await createFirebaseLogin(CONFIG, ['google'], () => language, {
    origin: ORIGIN,
    storage: memoryStorage(),
  });
  await login.sendLoginLink('sam@example.com');
  language = 'fr';
  await login.login();
  // Google tells these two apart by region.
  language = 'zh';
  await login.sendLoginLink('sam@example.com');
  language = 'pt';
  await login.sendLoginLink('sam@example.com');
  expect(firebase.asked).toEqual(['vi', 'fr', 'zh-CN', 'pt-BR']);
});

describe('email sign-in links', () => {
  test('sends the trimmed email a link to the link page, and keeps the email for it', async () => {
    const storage = memoryStorage();
    const login = await createFirebaseLogin(CONFIG, [], english, {
      origin: ORIGIN,
      storage,
    });
    expect(login.available).toBe(true);
    expect(login.emailLink).toBe(true);
    await login.sendLoginLink('  sam@example.com ');
    expect(firebase.sentLinks).toEqual([
      {
        email: 'sam@example.com',
        url: 'https://app.example/login/email',
        handleCodeInApp: true,
      },
    ]);
    expect(storage.getItem(EMAIL_FOR_SIGN_IN_KEY)).toBe('sam@example.com');
    // Sent, not logged in: that happens on the link page.
    expect(login.current()).toBeNull();
  });

  test('a link Firebase won’t send: why, as a LoginError, and no email kept', async () => {
    const storage = memoryStorage();
    const login = await createFirebaseLogin(CONFIG, ['google'], english, {
      origin: ORIGIN,
      storage,
    });
    for (const [code, reason] of [
      ['auth/invalid-email', 'invalid-email'],
      ['auth/missing-email', 'invalid-email'],
      ['auth/too-many-requests', 'too-many-requests'],
      ['auth/quota-exceeded', 'too-many-requests'],
      ['auth/network-request-failed', 'failed'],
    ] as const) {
      firebase.nextLinkFailure = code;
      const err = await login.sendLoginLink('sam@example.com').catch((e) => e);
      expect(err).toBeInstanceOf(LoginError);
      expect((err as LoginError).reason).toBe(reason);
    }
    expect(storage.values.size).toBe(0);
  });

  test('without the email login: no link goes', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    expect(login.emailLink).toBe(false);
    await expect(login.sendLoginLink('sam@example.com')).rejects.toBeInstanceOf(
      LoginError,
    );
    expect(firebase.sentLinks).toEqual([]);
  });
});

describe('finishing a sign-in link (the link page)', () => {
  async function sent(storage: EmailStorage) {
    const tab = await createFirebaseLogin(CONFIG, ['google'], english, {
      origin: ORIGIN,
      storage,
    });
    await tab.sendLoginLink('sam@example.com');
    return { tab, href: firebase.linkFor('sam@example.com') };
  }

  test('in the browser that asked: logs in, the asking tab hears it, and the email is forgotten', async () => {
    const storage = memoryStorage();
    const { tab, href } = await sent(storage);
    const changed = vi.fn();
    tab.onChange(changed);
    const finish = await finishEmailLink(CONFIG, href, storage);
    expect(finish.state).toBe('done');
    await settle();
    expect(tab.current()).toEqual({
      id: 'email-sam@example.com',
      name: 'sam@example.com',
      tier: Tier.UNKNOWN,
    });
    expect(changed).toHaveBeenCalled();
    expect(storage.values.size).toBe(0);
  });

  test('in another browser (no email kept): asks for it, then logs in with it trimmed', async () => {
    const { href } = await sent(memoryStorage());
    const finish = await finishEmailLink(CONFIG, href, memoryStorage());
    expect(finish.state).toBe('needs-email');
    expect(firebase.linkSignIns).toBe(0);
    await expect(finish.confirm('  Sam@Example.com ')).resolves.toBe('done');
    expect(firebase.loggedIn?.email).toBe('sam@example.com');
  });

  test('an email that isn’t the link’s: refused as invalid-email, and the link still works', async () => {
    const { href } = await sent(memoryStorage());
    const finish = await finishEmailLink(CONFIG, href, memoryStorage());
    const err = await finish.confirm('kim@example.com').catch((e) => e);
    expect((err as LoginError).reason).toBe('invalid-email');
    await expect(finish.confirm('sam@example.com')).resolves.toBe('done');
  });

  test('a kept email that isn’t the link’s (asked for again since): asks for the email', async () => {
    const storage = memoryStorage();
    const { href } = await sent(storage);
    storage.setItem(EMAIL_FOR_SIGN_IN_KEY, 'kim@example.com');
    const finish = await finishEmailLink(CONFIG, href, storage);
    expect(finish.state).toBe('needs-email');
  });

  test('a used link: expired, from the start or once confirmed', async () => {
    const storage = memoryStorage();
    const { href } = await sent(storage);
    await finishEmailLink(CONFIG, href, storage);
    await firebase.signOut();
    storage.setItem(EMAIL_FOR_SIGN_IN_KEY, 'sam@example.com');
    expect((await finishEmailLink(CONFIG, href, storage)).state).toBe(
      'expired',
    );
    const asked = await finishEmailLink(CONFIG, href, memoryStorage());
    await expect(asked.confirm('sam@example.com')).resolves.toBe('expired');
  });

  test('a used link opened again where it logged in (the email forgotten): done, not asking for the email', async () => {
    const storage = memoryStorage();
    const { href } = await sent(storage);
    expect((await finishEmailLink(CONFIG, href, storage)).state).toBe('done');
    expect(storage.values.size).toBe(0);
    expect((await finishEmailLink(CONFIG, href, storage)).state).toBe('done');
  });

  test('a link for someone else, opened while logged in, no email kept: asks for the email', async () => {
    const { href } = await sent(memoryStorage());
    firebase.signInElsewhere({ uid: 'kim', email: 'kim@example.com' });
    const finish = await finishEmailLink(CONFIG, href, memoryStorage());
    expect(finish.state).toBe('needs-email');
    expect(firebase.loggedIn?.email).toBe('kim@example.com');
  });

  test('a link that couldn’t be tried (the network): fails, rather than saying it was opened elsewhere', async () => {
    const storage = memoryStorage();
    const { href } = await sent(storage);
    firebase.nextLinkSignInFailure = 'auth/network-request-failed';
    await expect(finishEmailLink(CONFIG, href, storage)).rejects.toThrow();
    // The link wasn't used: a reload tries it again.
    expect((await finishEmailLink(CONFIG, href, storage)).state).toBe('done');
  });

  test('no link in the address (a reload after use): done when logged in, else expired, trying nothing', async () => {
    const plain = `${ORIGIN}/login/email`;
    expect((await finishEmailLink(CONFIG, plain, memoryStorage())).state).toBe(
      'expired',
    );
    firebase.signInElsewhere(SAM);
    expect((await finishEmailLink(CONFIG, plain, memoryStorage())).state).toBe(
      'done',
    );
    expect(firebase.linkSignIns).toBe(0);
  });

  test('a page whose storage throws (blocked): sends anyway, and the link page asks for the email', async () => {
    const blocked: EmailStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const tab = await createFirebaseLogin(CONFIG, [], english, {
      origin: ORIGIN,
      storage: blocked,
    });
    await tab.sendLoginLink('sam@example.com');
    const finish = await finishEmailLink(
      CONFIG,
      firebase.linkFor('sam@example.com'),
      blocked,
    );
    expect(finish.state).toBe('needs-email');
    await expect(finish.confirm('sam@example.com')).resolves.toBe('done');
  });
});
