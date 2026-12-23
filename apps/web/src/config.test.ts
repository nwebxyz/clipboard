import { describe, expect, test } from 'vitest';
import { authWarning, readConfig } from './config';

describe('readConfig', () => {
  test('unset API URL means the mock in dev and an error in a build', () => {
    expect(readConfig({}, 'dev').api).toEqual({ kind: 'mock' });
    expect(() => readConfig({}, 'build')).toThrow(
      'VITE_API_URL is required for a build',
    );
    expect(readConfig({ VITE_API_URL: 'mock' }, 'build').api).toEqual({
      kind: 'mock',
    });
  });

  test('an empty or blank API URL counts as unset', () => {
    for (const blank of ['', '   ', '\t\n']) {
      expect(readConfig({ VITE_API_URL: blank }, 'dev').api).toEqual({
        kind: 'mock',
      });
      expect(() => readConfig({ VITE_API_URL: blank }, 'build')).toThrow(
        'VITE_API_URL is required for a build. Set it to your API\'s URL, or to "mock" for a demo.',
      );
    }
  });

  test('a URL selects the real API, without a trailing slash', () => {
    expect(
      readConfig({ VITE_API_URL: 'https://api.example.test/' }, 'build').api,
    ).toEqual({ kind: 'url', url: 'https://api.example.test' });
    expect(
      readConfig({ VITE_API_URL: ' http://localhost:8080// ' }, 'dev').api,
    ).toEqual({ kind: 'url', url: 'http://localhost:8080' });
    expect(
      readConfig({ VITE_API_URL: 'https://example.test/api/v1/' }, 'dev').api,
    ).toEqual({ kind: 'url', url: 'https://example.test/api/v1' });
    expect(() => readConfig({ VITE_API_URL: 'not a url' }, 'build')).toThrow();
  });

  test("a path is the API on the page's own origin, so one build works behind any hostname", () => {
    // The build's check has no page: the path stays as it is.
    expect(readConfig({ VITE_API_URL: '/' }, 'build').api).toEqual({
      kind: 'url',
      url: '/',
    });
    expect(readConfig({ VITE_API_URL: ' /api/ ' }, 'build').api).toEqual({
      kind: 'url',
      url: '/api',
    });
    // In the page, it resolves against the page's origin.
    const origin = 'https://clip.example.test';
    expect(readConfig({ VITE_API_URL: '/' }, 'build', origin).api).toEqual({
      kind: 'url',
      url: 'https://clip.example.test',
    });
    expect(
      readConfig({ VITE_API_URL: '/api/v1/' }, 'dev', `${origin}/`).api,
    ).toEqual({ kind: 'url', url: 'https://clip.example.test/api/v1' });
    // An absolute URL ignores the page's origin.
    expect(
      readConfig({ VITE_API_URL: 'https://api.example.test' }, 'build', origin)
        .api,
    ).toEqual({ kind: 'url', url: 'https://api.example.test' });
  });

  test('anything but "mock", an absolute http(s) URL or a same-origin path is refused, without echoing it', () => {
    const secret = 'hunter2';
    for (const bad of [
      'ftp://example.test',
      'relative/path',
      'example.test',
      'javascript:alert(1)',
      `https://user:${secret}@`,
      'MOCK',
      // Paths that would leave the page's origin.
      '//evil.example.test',
      '/\\evil.example.test',
      `//${secret}@evil.example.test`,
      // A query or a fragment, which a base URL can't carry, in either form.
      '/api?x',
      '/api?',
      '/#x',
      `/api?token=${secret}`,
      'https://api.example.test/?x=1',
      'https://api.example.test?',
      'https://api.example.test/#frag',
      `https://api.example.test/v1?token=${secret}`,
    ]) {
      for (const mode of ['dev', 'build'] as const) {
        for (const origin of [undefined, 'https://clip.example.test']) {
          let message = '';
          try {
            readConfig({ VITE_API_URL: bad }, mode, origin);
          } catch (error) {
            message = (error as Error).message;
          }
          expect(message, `${bad} in ${mode} at ${origin}`).not.toBe('');
          expect(message).not.toContain(secret);
          expect(message).not.toContain(bad);
        }
      }
    }
  });

  test('GitHub link: default, or hidden when empty', () => {
    expect(readConfig({}, 'dev').githubUrl).toBe(
      'https://github.com/nwebxyz/clipboard',
    );
    expect(
      readConfig({ VITE_GITHUB_URL: '' }, 'dev').githubUrl,
    ).toBeUndefined();
    expect(
      readConfig({ VITE_GITHUB_URL: 'https://git.example.test/clip' }, 'dev')
        .githubUrl,
    ).toBe('https://git.example.test/clip');
  });

  test('Contact email: default, or no Contact page when empty', () => {
    expect(readConfig({}, 'dev').contactEmail).toBe('hello@clipboard.now');
    for (const blank of ['', '  ']) {
      expect(
        readConfig({ VITE_CONTACT_EMAIL: blank }, 'dev').contactEmail,
      ).toBeUndefined();
    }
    expect(
      readConfig({ VITE_CONTACT_EMAIL: ' hello@example.test ' }, 'dev')
        .contactEmail,
    ).toBe('hello@example.test');
  });

  describe('login', () => {
    const FIREBASE = {
      VITE_API_URL: 'https://api.example.test',
      VITE_AUTH_PROVIDER: 'firebase',
      VITE_FIREBASE_API_KEY: 'key',
      VITE_FIREBASE_AUTH_DOMAIN: 'example.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'example',
      VITE_FIREBASE_APP_ID: '1:2:web:3',
    };

    test('off unless the provider is firebase', () => {
      expect(readConfig({}, 'dev').auth).toEqual({ provider: 'none' });
      for (const value of ['none', 'other', '', 'Firebase']) {
        expect(
          readConfig({ ...FIREBASE, VITE_AUTH_PROVIDER: value }, 'dev').auth,
        ).toEqual({ provider: 'none' });
      }
    });

    test('firebase with all four values: its config and Google by default', () => {
      expect(
        readConfig({ ...FIREBASE, VITE_AUTH_PROVIDER: ' firebase ' }, 'build')
          .auth,
      ).toEqual({
        provider: 'firebase',
        firebase: {
          apiKey: 'key',
          authDomain: 'example.firebaseapp.com',
          projectId: 'example',
          appId: '1:2:web:3',
        },
        providers: ['google'],
        emailLink: false,
      });
    });

    test('firebase without one of the four values: off, naming what it lacks', () => {
      for (const name of [
        'VITE_FIREBASE_API_KEY',
        'VITE_FIREBASE_AUTH_DOMAIN',
        'VITE_FIREBASE_PROJECT_ID',
        'VITE_FIREBASE_APP_ID',
      ]) {
        for (const value of [undefined, '', '  ']) {
          const auth = readConfig({ ...FIREBASE, [name]: value }, 'build').auth;
          expect(auth).toEqual({ provider: 'none', missing: [name] });
          expect(authWarning(auth)).toContain(name);
        }
      }
      const auth = readConfig({ VITE_AUTH_PROVIDER: 'firebase' }, 'dev').auth;
      expect(auth.provider).toBe('none');
      expect(auth.provider === 'none' && auth.missing).toHaveLength(4);
    });

    test('the warning names env vars, never a value', () => {
      const auth = readConfig(
        { ...FIREBASE, VITE_FIREBASE_APP_ID: '' },
        'dev',
      ).auth;
      const warning = authWarning(auth) ?? '';
      expect(warning).toContain('VITE_FIREBASE_APP_ID');
      expect(warning).not.toContain('key');
      expect(warning).not.toContain('example');
      expect(authWarning(readConfig({}, 'dev').auth)).toBeUndefined();
      expect(authWarning(readConfig(FIREBASE, 'dev').auth)).toBeUndefined();
    });

    test('VITE_LOGIN_PROVIDERS: the ways to log in, in order, repeats dropped', () => {
      const providers = (value: string | undefined) => {
        const auth = readConfig(
          { ...FIREBASE, VITE_LOGIN_PROVIDERS: value },
          'build',
        ).auth;
        return auth.provider === 'firebase' ? auth.providers : undefined;
      };
      expect(providers(undefined)).toEqual(['google']);
      expect(providers('')).toEqual(['google']);
      expect(providers(' , ')).toEqual(['google']);
      expect(providers('github')).toEqual(['github']);
      expect(providers(' microsoft, google ,github,google ')).toEqual([
        'microsoft',
        'google',
        'github',
      ]);
      expect(
        providers('google,github,microsoft,apple,facebook,twitter'),
      ).toEqual([
        'google',
        'github',
        'microsoft',
        'apple',
        'facebook',
        'twitter',
      ]);
    });

    test('email: the email field, apart from the pop-up providers, wherever it is listed', () => {
      const auth = (value: string | undefined) => {
        const read = readConfig(
          { ...FIREBASE, VITE_LOGIN_PROVIDERS: value },
          'build',
        ).auth;
        return read.provider === 'firebase'
          ? { providers: read.providers, emailLink: read.emailLink }
          : undefined;
      };
      expect(auth(undefined)).toEqual({
        providers: ['google'],
        emailLink: false,
      });
      expect(auth('google,email,github')).toEqual({
        providers: ['google', 'github'],
        emailLink: true,
      });
      expect(auth(' email ')).toEqual({ providers: [], emailLink: true });
      expect(auth('email,email,google')).toEqual({
        providers: ['google'],
        emailLink: true,
      });
    });

    test('a name that is not a way to log in fails, without echoing it', () => {
      for (const value of [
        'e-mail',
        'Email',
        'Google',
        'google;github',
        'secret-ish',
      ]) {
        let message = '';
        try {
          readConfig({ ...FIREBASE, VITE_LOGIN_PROVIDERS: value }, 'build');
        } catch (err) {
          message = (err as Error).message;
        }
        expect(message).toContain('VITE_LOGIN_PROVIDERS');
        expect(message).not.toContain(value);
      }
    });

    test('VITE_LOGIN_PROVIDERS is not read while login is off', () => {
      expect(() =>
        readConfig({ VITE_LOGIN_PROVIDERS: 'nope' }, 'build'),
      ).toThrow('VITE_API_URL');
      expect(
        readConfig(
          { VITE_API_URL: 'mock', VITE_LOGIN_PROVIDERS: 'nope' },
          'build',
        ).auth,
      ).toEqual({ provider: 'none' });
    });
  });

  describe('VITE_SITE_URL', () => {
    const site = (value?: string) =>
      readConfig({ VITE_API_URL: 'mock', VITE_SITE_URL: value }, 'build')
        .siteUrl;

    test('unset or blank: the build has no address of its own', () => {
      expect(site()).toBeUndefined();
      expect(site('  ')).toBeUndefined();
    });

    test('is the origin the app is served from, without a trailing slash', () => {
      expect(site(' https://clip.example.test/ ')).toBe(
        'https://clip.example.test',
      );
      expect(site('http://localhost:5173')).toBe('http://localhost:5173');
    });

    test.each([
      'clip.example.test',
      'ftp://clip.example.test',
      'https://clip.example.test/app',
      'https://clip.example.test/?a=1',
      'https://clip.example.test/#a',
      'https://user:pw@clip.example.test',
    ])('%s fails, without echoing it', (value) => {
      let message = '';
      try {
        site(value);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain('VITE_SITE_URL');
      expect(message).not.toContain(value);
    });
  });

  describe('VITE_PRERENDER', () => {
    const prerender = (value?: string) =>
      readConfig({ VITE_API_URL: 'mock', VITE_PRERENDER: value }, 'build')
        .prerender;

    test('is off unless it is "true"', () => {
      expect(prerender()).toBe(false);
      expect(prerender('')).toBe(false);
      expect(prerender(' false ')).toBe(false);
      expect(prerender(' true ')).toBe(true);
    });

    test('anything else fails: a typo must not turn it off unseen', () => {
      expect(() => prerender('yes')).toThrow('VITE_PRERENDER');
    });
  });
});
