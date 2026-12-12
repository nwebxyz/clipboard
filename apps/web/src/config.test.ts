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

  test('anything but an absolute http(s) URL is refused, without echoing it', () => {
    const secret = 'hunter2';
    for (const bad of [
      'ftp://example.test',
      '/relative/path',
      'example.test',
      'javascript:alert(1)',
      `https://user:${secret}@`,
      'MOCK',
    ]) {
      for (const mode of ['dev', 'build'] as const) {
        let message = '';
        try {
          readConfig({ VITE_API_URL: bad }, mode);
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message, `${bad} in ${mode}`).not.toBe('');
        expect(message).not.toContain(secret);
        expect(message).not.toContain(bad);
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
