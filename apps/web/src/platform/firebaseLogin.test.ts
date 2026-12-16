import { Tier } from '@clipboard/proto-gen';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  LOGIN_PROVIDERS,
  LoginError,
  type LoginProvider,
} from '../client/login';
import type { FirebaseConfig } from '../config';
import { createFirebaseLogin } from './firebaseLogin';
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

/** Lets Firebase's listeners hear of a change, as they do a moment later. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => firebase.reset());

describe('createFirebaseLogin', () => {
  test('starts Firebase with the config, in the browser’s language, once it has read the login it kept', async () => {
    let read!: () => void;
    firebase.ready = new Promise<void>((resolve) => (read = resolve));
    let made = false;
    const making = createFirebaseLogin(CONFIG, ['google']).then((login) => {
      made = true;
      return login;
    });
    await settle();
    expect(made).toBe(false);
    read();
    const login = await making;
    expect(firebase.apps).toEqual([CONFIG]);
    expect(firebase.auths[0]?.languageFromDevice).toBe(true);
    expect(login.available).toBe(true);
    expect(login.providers).toEqual(['google']);
    expect(login.current()).toBeNull();
  });

  test('a login Firebase kept from an earlier visit is there from the start', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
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
    const login = await createFirebaseLogin(CONFIG, ['google', 'github']);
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
    const login = await createFirebaseLogin(CONFIG, ['microsoft', 'google']);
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
    const login = await createFirebaseLogin(CONFIG, LOGIN_PROVIDERS);
    await login.login(provider);
    expect(firebase.popups).toEqual([providerId]);
  });

  test('a way to log in the build doesn’t offer: refused, with no pop-up', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google']);
    await expect(login.login('github')).rejects.toBeInstanceOf(LoginError);
    expect(firebase.popups).toEqual([]);
  });

  test('already logged in: nothing opens', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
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
      const login = await createFirebaseLogin(CONFIG, ['google']);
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
      const login = await createFirebaseLogin(CONFIG, ['google']);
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
    expect(await nameAfter({ uid: 'a' })).toBe('Your account');
  });
});

describe('logging out', () => {
  test('signs out of Firebase, and resolves logged out', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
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
    const login = await createFirebaseLogin(CONFIG, ['google']);
    await expect(login.token()).resolves.toBeNull();
  });

  test('Firebase’s ID token, the same one while it’s fresh', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
    const first = await login.token();
    expect(first).toBe(firebase.currentToken);
    await expect(login.token()).resolves.toBe(first);
    expect(firebase.tokensIssued).toBe(1);
  });

  test('renewed before it goes, once it has expired', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
    const first = await login.token();
    firebase.expireToken();
    const second = await login.token();
    expect(second).not.toBe(first);
    expect(second).toBe(firebase.currentToken);
    expect(firebase.tokensIssued).toBe(2);
  });

  test('one Firebase can’t renew (the account disabled): rejects, and the login ends', async () => {
    firebase.reset({}, SAM);
    const login = await createFirebaseLogin(CONFIG, ['google']);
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
    const login = await createFirebaseLogin(CONFIG, ['google']);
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
