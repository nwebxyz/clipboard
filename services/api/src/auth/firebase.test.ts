import { describe, expect, test } from 'vitest';
import { firebaseVerifier } from './firebase';
import { InvalidCredentialsError } from './identity';

/*
 * AUTH_VERIFIER=firebase: the API checks the Firebase ID token itself. Bad
 * credentials are the caller's problem (unauthenticated); anything else means
 * the token couldn't be checked (unavailable).
 */

const verifier = firebaseVerifier({
  async verifyIdToken(token) {
    if (token === 'good') {
      return { uid: 'u1', email: 'a@example.com', name: 'Sam' };
    }
    if (token === 'network') {
      throw Object.assign(new Error('down'), { code: 'app/network-error' });
    }
    if (token === 'internal') {
      throw Object.assign(new Error('oops'), { code: 'auth/internal-error' });
    }
    throw Object.assign(new Error('expired'), {
      code: 'auth/id-token-expired',
    });
  },
});

const headers = (authorization?: string) =>
  new Headers(authorization === undefined ? {} : { authorization });

describe('firebaseVerifier', () => {
  test('no credentials: anonymous', async () => {
    expect(await verifier.verify(headers())).toBeNull();
  });

  test('a good token: the identity', async () => {
    expect(await verifier.verify(headers('Bearer good'))).toEqual({
      userId: 'u1',
      email: 'a@example.com',
      name: 'Sam',
    });
  });

  test('not a bearer token: invalid credentials', async () => {
    await expect(verifier.verify(headers('Basic x'))).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
    await expect(verifier.verify(headers('Bearer '))).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
  });

  test('a token Firebase refuses: invalid credentials', async () => {
    await expect(
      verifier.verify(headers('Bearer expired')),
    ).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  test('Firebase unreachable or failing: rethrown as is', async () => {
    await expect(
      verifier.verify(headers('Bearer network')),
    ).rejects.toMatchObject({
      code: 'app/network-error',
    });
    await expect(
      verifier.verify(headers('Bearer internal')),
    ).rejects.toMatchObject({
      code: 'auth/internal-error',
    });
  });
});
