import { describe, expect, test } from 'vitest';
import { readConfig } from './config.js';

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

  test('Contact link: mailto: VITE_CONTACT_EMAIL, hidden when it is unset or empty', () => {
    expect(readConfig({}, 'dev').contactEmail).toBeUndefined();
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

  test('login is off unless the provider is firebase', () => {
    expect(readConfig({}, 'dev').authProvider).toBe('none');
    expect(readConfig({ VITE_AUTH_PROVIDER: 'none' }, 'dev').authProvider).toBe(
      'none',
    );
    expect(
      readConfig({ VITE_AUTH_PROVIDER: 'other' }, 'dev').authProvider,
    ).toBe('none');
    expect(
      readConfig({ VITE_AUTH_PROVIDER: 'firebase' }, 'dev').authProvider,
    ).toBe('firebase');
  });
});
