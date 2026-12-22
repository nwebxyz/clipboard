import { describe, expect, test, vi } from 'vitest';
import { LOGIN_UNAVAILABLE_MESSAGE, createAnonymousLogin } from './login';

describe('createAnonymousLogin', () => {
  test('is not available and has no user or token', async () => {
    const login = createAnonymousLogin();
    expect(login.available).toBe(false);
    expect(login.current()).toBeNull();
    await expect(login.token()).resolves.toBeNull();
  });

  test('login rejects with a clear error, and logout resolves', async () => {
    const login = createAnonymousLogin();
    await expect(login.login()).rejects.toThrow(LOGIN_UNAVAILABLE_MESSAGE);
    await expect(login.login()).rejects.toBeInstanceOf(Error);
    await expect(login.logout()).resolves.toBeUndefined();
    expect(login.current()).toBeNull();
  });

  test('offers no email login, and sending a link rejects', async () => {
    const login = createAnonymousLogin();
    expect(login.emailLink).toBe(false);
    await expect(login.sendLoginLink('sam@example.com')).rejects.toThrow(
      LOGIN_UNAVAILABLE_MESSAGE,
    );
  });

  test('onChange returns an unsubscribe and never fires', async () => {
    const login = createAnonymousLogin();
    const fn = vi.fn();
    const unsubscribe = login.onChange(fn);
    await login.logout();
    await login.login().catch(() => {});
    expect(fn).not.toHaveBeenCalled();
    expect(() => {
      unsubscribe();
      unsubscribe();
    }).not.toThrow();
  });
});
