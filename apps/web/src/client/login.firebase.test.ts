import type { Interceptor } from '@connectrpc/connect';
import { deviceIdFromSecret } from '@clipboard/crypto';
import { Tier } from '@clipboard/proto-gen';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestWorld, type TestWorld } from '../mock/testing/world';
import type { FirebaseConfig } from '../config';
import {
  createFirebaseLogin,
  finishEmailLink,
} from '../platform/firebaseLogin';
import { type FakeAccount, firebase } from '../platform/testing/fakeFirebase';
import { createMemoryDeviceStore, type DeviceStore } from './identity';
import { LoginError } from './login';
import { clipboardOf } from './testing/engine';
import { deviceIdOf } from './testing/joining';
import type { Engine } from './types';

vi.mock(
  'firebase/app',
  async () => (await import('../platform/testing/fakeFirebase')).fakeAppModule,
);
vi.mock(
  'firebase/auth',
  async () => (await import('../platform/testing/fakeFirebase')).fakeAuthModule,
);

/*
 * Logging in and out with Firebase, end to end: real engines with the real
 * Firebase login (platform/firebaseLogin.ts) over a fake of the Firebase SDK,
 * against the mock API, which takes the ID tokens Firebase issues as login
 * tokens (docs/devices.md, "Logging in and out"). Two engines on one device
 * store and one Firebase are two tabs of a browser.
 */

const CONFIG: FirebaseConfig = {
  apiKey: 'key',
  authDomain: 'example.firebaseapp.com',
  projectId: 'example',
  appId: '1:2:web:3',
};

const SAM: FakeAccount = { uid: 'sam', displayName: 'Sam' };
const ALEX: FakeAccount = { uid: 'alex', displayName: 'Alex' };

/** What each call to the API carried as its login token (null: none). */
type Tokens = (string | null)[];

function recordTokens(tokens: Tokens): Interceptor {
  return (next) => (req) => {
    const auth = req.header.get('authorization');
    tokens.push(auth === null ? null : auth.replace(/^Bearer /, ''));
    return next(req);
  };
}

let world: TestWorld;

/**
 * A fresh world, and Firebase issuing tokens the mock API knows. `kept`: the
 * login Firebase kept from an earlier visit.
 */
function setup(kept: FakeAccount | null = null) {
  world = createTestWorld();
  firebase.reset(
    {
      issueToken: (a) =>
        world.server.users.add({
          id: a.uid,
          name: a.displayName ?? a.uid,
          tier: Tier.FREE,
        }),
    },
    kept,
  );
}

const english = () => 'en' as const;

/** A tab: an engine with its own Firebase login, on `store` when given. */
async function tab(o: { store?: DeviceStore; tokens?: Tokens } = {}) {
  const login = await createFirebaseLogin(
    CONFIG,
    ['google', 'github'],
    english,
  );
  return world.device({
    name: 'Mango',
    login,
    store: o.store,
    intercept: o.tokens && recordTokens(o.tokens),
  });
}

const inState = (e: Engine, id: string) =>
  e.getState().clipboards.some((c) => c.clipboard.id === id);

const listed = (e: Engine, deviceId: string) =>
  e.getState().myDevices.some((d) => d.id === deviceId);

beforeEach(() => setup());

describe('logging in with Firebase', () => {
  test('the pop-up opens in the click’s turn; then the device is registered and the stream taken over with the token', async () => {
    const tokens: Tokens = [];
    const mango = await tab({ tokens });
    const deviceId = deviceIdOf(mango);
    expect(mango.getState()).toMatchObject({
      loginAvailable: true,
      loginProviders: ['google', 'github'],
      loginEmail: false,
      user: null,
    });
    const id = await mango.startClipboard([]);
    const [before] = world.server.debug.streams(deviceId);
    expect(tokens.every((t) => t === null)).toBe(true);

    const loggingIn = mango.login('github');
    expect(firebase.popups).toEqual(['github.com']);
    await loggingIn;
    expect(firebase.redirects).toBe(0);
    expect(mango.getState().user).toEqual({
      id: 'sam',
      name: 'Sam',
      tier: Tier.UNKNOWN,
    });
    expect(world.server.debug.calls('CreateDevice')).toBe(1);
    await vi.waitFor(() => {
      expect(mango.getState().connection).toBe('open');
      const [after] = world.server.debug.streams(deviceId);
      expect(after?.previousStreamId).toBe(before?.id);
    });
    await vi.waitFor(() => expect(listed(mango, deviceId)).toBe(true));
    // Its clipboard stays, this device's only.
    expect(clipboardOf(mango, id)).toMatchObject({ localOnly: true });
    expect(tokens.at(-1)).toBe(firebase.currentToken);
  });

  test('a login Firebase kept: registered at start, the first stream logged in', async () => {
    setup(SAM);
    const tokens: Tokens = [];
    const mango = await tab({ tokens });
    expect(mango.getState().user?.id).toBe('sam');
    expect(world.server.debug.calls('CreateDevice')).toBe(1);
    expect(tokens.every((t) => t === firebase.currentToken)).toBe(true);
    await vi.waitFor(() => expect(listed(mango, deviceIdOf(mango))).toBe(true));
  });

  test('the person closes the pop-up: still logged out, nothing registered', async () => {
    const mango = await tab();
    firebase.nextPopup = { code: 'auth/popup-closed-by-user' };
    const err: unknown = await mango.login().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginError);
    expect((err as LoginError).reason).toBe('cancelled');
    expect(mango.getState().user).toBeNull();
    expect(world.server.debug.calls('CreateDevice')).toBe(0);
  });
});

describe('logging in with an email link', () => {
  test('the tab sends the link, the link page logs in, and the tab follows without leaving its page, keeping its clipboard', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => void values.set(k, v),
      removeItem: (k: string) => void values.delete(k),
    };
    const login = await createFirebaseLogin(CONFIG, ['google'], english, {
      origin: 'https://app.example',
      storage,
    });
    const mango = await world.device({ name: 'Mango', login });
    const deviceId = deviceIdOf(mango);
    expect(mango.getState()).toMatchObject({
      loginEmail: true,
      loginProviders: ['google'],
    });
    const id = await mango.startClipboard([]);

    await mango.sendLoginLink('sam@example.com');
    expect(firebase.sentLinks).toHaveLength(1);
    expect(mango.getState().user).toBeNull();

    const finish = await finishEmailLink(
      CONFIG,
      firebase.linkFor('sam@example.com'),
      storage,
    );
    expect(finish.state).toBe('done');
    await vi.waitFor(() =>
      expect(mango.getState().user?.name).toBe('sam@example.com'),
    );
    await vi.waitFor(() => expect(listed(mango, deviceId)).toBe(true));
    expect(clipboardOf(mango, id)).toMatchObject({ localOnly: true });
  });
});

describe('logging out with Firebase', () => {
  test('leaves, deletes the device, signs out of Firebase and becomes a new anonymous device', async () => {
    setup(SAM);
    const tokens: Tokens = [];
    const mango = await tab({ tokens });
    const old = deviceIdOf(mango);
    await mango.startClipboard([]);

    await mango.logout();
    expect(world.server.debug.calls('LeaveClipboards')).toBe(1);
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    expect(firebase.signOuts).toBe(1);
    expect(firebase.loggedIn).toBeNull();
    expect(mango.getState()).toMatchObject({
      user: null,
      notRemoved: null,
      clipboards: [],
      myDevices: [],
    });
    expect(deviceIdOf(mango)).not.toBe(old);
    // From now on, no token goes.
    tokens.length = 0;
    await vi.waitFor(() =>
      expect(world.server.debug.streams(deviceIdOf(mango))).toHaveLength(1),
    );
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((t) => t === null)).toBe(true);
  });
});

describe('a new identity with Firebase', () => {
  test('a device the API has on another account becomes a new device, registered to this one', async () => {
    setup(SAM);
    const store = createMemoryDeviceStore();
    const first = await tab({ store });
    const old = deviceIdOf(first);
    await vi.waitFor(() => expect(listed(first, old)).toBe(true));
    first.stop();
    // Someone else logs in on this browser, which was never logged out.
    firebase.reset({ issueToken: tokenFor }, ALEX);

    const again = await tab({ store });
    // Refused (REGISTERED_TO_ANOTHER_USER), then registered as a new device.
    expect(world.server.debug.calls('CreateDevice')).toBe(3);
    expect(again.getState().user?.id).toBe('alex');
    expect(deviceIdOf(again)).not.toBe(old);
    const stored = await store.load();
    expect(stored?.name).toBe('Mango');
    await vi.waitFor(() => expect(listed(again, deviceIdOf(again))).toBe(true));
  });
});

describe('the token', () => {
  test('one that expired is renewed before the next call: the API takes the new one', async () => {
    setup(SAM);
    const tokens: Tokens = [];
    const mango = await tab({ tokens });
    await vi.waitFor(() => expect(listed(mango, deviceIdOf(mango))).toBe(true));
    const first = firebase.currentToken!;
    firebase.expireToken();
    // The API refuses the expired one from now on.
    world.server.users.remove(first);

    await mango.renameDevice(deviceIdOf(mango), 'Kiwi');
    expect(firebase.tokensIssued).toBe(2);
    expect(tokens.at(-1)).toBe(firebase.currentToken);
    expect(tokens.at(-1)).not.toBe(first);
    expect(mango.getState().loginRefused).toBe(false);
  });

  test('one the API refuses all the same: the call fails and the person is told, until the login changes', async () => {
    setup(SAM);
    const mango = await tab();
    await vi.waitFor(() => expect(listed(mango, deviceIdOf(mango))).toBe(true));
    // Revoked on the API's side, while Firebase still holds it.
    world.server.users.remove(firebase.currentToken!);

    await expect(
      mango.renameDevice(deviceIdOf(mango), 'Kiwi'),
    ).rejects.toThrow();
    expect(mango.getState().loginRefused).toBe(true);
    expect(mango.getState().user?.id).toBe('sam');

    await mango.logout();
    expect(mango.getState().loginRefused).toBe(false);
  });

  test('one Firebase can’t renew (the account disabled): Firebase ends the login, and the tab follows', async () => {
    setup(SAM);
    const mango = await tab();
    const old = deviceIdOf(mango);
    const id = await mango.startClipboard([]);
    firebase.disabled = true;
    firebase.expireToken();

    await expect(mango.renameDevice(old, 'Kiwi')).rejects.toThrow();
    await vi.waitFor(() => expect(mango.getState().user).toBeNull());
    await vi.waitFor(() => expect(deviceIdOf(mango)).not.toBe(old));
    // No token left to take it off the account: the person is told. (It was
    // renamed here before the call that failed.)
    expect(mango.getState().notRemoved).toEqual({
      deviceId: old,
      name: 'Kiwi',
    });
    expect(world.server.debug.calls('DeleteDevice')).toBe(0);
    expect(inState(mango, id)).toBe(false);
    await vi.waitFor(() =>
      expect(world.server.debug.streams(deviceIdOf(mango))).toHaveLength(1),
    );
  });
});

describe('the engine’s own life', () => {
  test('a login in another tab while the page loads, before the engine listens: followed once it has started', async () => {
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const mango = await world.device({ name: 'Mango', login, start: false });
    firebase.signInElsewhere(SAM);
    await vi.waitFor(() => expect(login.current()?.id).toBe('sam'));
    expect(mango.getState().user).toBeNull();

    await mango.start();
    await vi.waitFor(() => expect(mango.getState().user?.id).toBe('sam'));
    await vi.waitFor(() => expect(listed(mango, deviceIdOf(mango))).toBe(true));
  });

  test('a stopped engine follows nothing: a logout elsewhere as it stops changes no device', async () => {
    setup(SAM);
    const store = createMemoryDeviceStore();
    const login = await createFirebaseLogin(CONFIG, ['google'], english);
    const mango = await world.device({ name: 'Mango', login, store });
    const before = await store.load();
    // Runs right after the engine's own listener, which queues its follow.
    login.onChange(() => mango.stop());

    firebase.signOutElsewhere();
    await vi.waitFor(() => expect(login.current()).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const after = await store.load();
    expect(after?.secret).toEqual(before?.secret);
    expect(world.server.debug.calls('LeaveClipboards')).toBe(0);
  });
});

describe('another tab', () => {
  test('logs out: this tab leaves its clipboards and takes the new device it made', async () => {
    setup(SAM);
    const store = createMemoryDeviceStore();
    const tabA = await tab({ store });
    const tabB = await tab({ store });
    const old = deviceIdOf(tabB);
    expect(deviceIdOf(tabA)).toBe(old);
    const id = await tabB.startClipboard([]);

    await tabA.logout();
    await vi.waitFor(() => expect(tabB.getState().user).toBeNull());
    await vi.waitFor(() => expect(deviceIdOf(tabB)).toBe(deviceIdOf(tabA)));
    expect(deviceIdOf(tabB)).not.toBe(old);
    expect(inState(tabB, id)).toBe(false);
    // Tab A took the old device off the account.
    expect(tabB.getState().notRemoved).toBeNull();
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
    await vi.waitFor(() =>
      expect(world.server.debug.streams(deviceIdOf(tabB))).toHaveLength(2),
    );
  });

  test('logs out while this tab still follows it, and this tab logs out too: one new device, and nothing wrongly said', async () => {
    setup(SAM);
    const store = createMemoryDeviceStore();
    const tabA = await tab({ store });
    const tabB = await tab({ store });
    await tabB.startClipboard([]);

    await tabA.logout();
    // Log out here before this tab has caught up with tab A's.
    await tabB.logout();
    await vi.waitFor(() => expect(tabB.getState().user).toBeNull());
    expect(deviceIdOf(tabB)).toBe(deviceIdOf(tabA));
    const stored = await store.load();
    expect(deviceIdOf(tabB)).toBe(await deviceIdFromSecret(stored!.secret));
    expect(tabB.getState().notRemoved).toBeNull();
    expect(world.server.debug.calls('DeleteDevice')).toBe(1);
  });

  test('logged out, then this tab’s own logout, before its Firebase told it: takes tab A’s device, and nothing wrongly said', async () => {
    setup(SAM);
    const store = createMemoryDeviceStore();
    const tabA = await tab({ store });
    // Tab B's Firebase hears of nothing: it never tells this engine.
    const quiet = await createFirebaseLogin(CONFIG, ['google'], english);
    const tabB = await world.device({
      name: 'Mango',
      store,
      login: { ...quiet, onChange: () => () => {} },
    });
    await tabA.logout();
    expect(tabB.getState().user?.id).toBe('sam');

    await tabB.logout();
    expect(tabB.getState().user).toBeNull();
    expect(deviceIdOf(tabB)).toBe(deviceIdOf(tabA));
    // Tab A took the old device off the account; tab B's DeleteDevice found it gone.
    expect(tabB.getState().notRemoved).toBeNull();
  });

  test('logs in: this tab registers and takes its stream over with the token, keeping its clipboard', async () => {
    const tokens: Tokens = [];
    const mango = await tab({ tokens });
    const deviceId = deviceIdOf(mango);
    const id = await mango.startClipboard([]);
    const [before] = world.server.debug.streams(deviceId);

    firebase.signInElsewhere(SAM);
    await vi.waitFor(() => expect(mango.getState().user?.id).toBe('sam'));
    await vi.waitFor(() => expect(listed(mango, deviceId)).toBe(true));
    expect(world.server.debug.calls('CreateDevice')).toBe(1);
    const [after] = world.server.debug.streams(deviceId);
    expect(after?.previousStreamId).toBe(before?.id);
    expect(clipboardOf(mango, id)).toMatchObject({ localOnly: true });
    expect(tokens.at(-1)).toBe(firebase.currentToken);
  });

  test('logs in: shown at once, and followed until registered and the stream taken over, which is what a login waits for', async () => {
    const mango = await tab();
    const seen: { following: boolean; created: number }[] = [];
    const unsubscribe = mango.subscribe(() => {
      const s = mango.getState();
      if (s.user !== null) {
        seen.push({
          following: s.followingLogin,
          created: world.server.debug.calls('CreateDevice'),
        });
      }
    });
    firebase.signInElsewhere(SAM);
    await vi.waitFor(() =>
      expect(mango.getState()).toMatchObject({
        user: { id: 'sam' },
        followingLogin: false,
      }),
    );
    unsubscribe();
    expect(seen[0]).toEqual({ following: true, created: 0 });
    expect(seen.find((x) => !x.following)?.created).toBe(1);
  });

  test('logs in to another account: this tab logs out, then in as that one', async () => {
    setup(SAM);
    const mango = await tab();
    const old = deviceIdOf(mango);

    firebase.signInElsewhere(ALEX);
    await vi.waitFor(() => expect(mango.getState().user?.id).toBe('alex'));
    const now = deviceIdOf(mango);
    expect(now).not.toBe(old);
    await vi.waitFor(() => expect(listed(mango, now)).toBe(true));
  });
});

function tokenFor(a: FakeAccount): string {
  return world.server.users.add({
    id: a.uid,
    name: a.displayName ?? a.uid,
    tier: Tier.FREE,
  });
}
