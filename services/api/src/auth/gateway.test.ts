import { describe, expect, test } from 'vitest';
import { gatewayVerifier } from './gateway';
import { InvalidCredentialsError } from './identity';

/*
 * AUTH_VERIFIER=gateway: a gateway verified the token and forwards its claims
 * as base64url JSON (services/api/CLAUDE.md, "Verifying identity").
 */

const HEADER = 'X-Endpoint-API-UserInfo';
const encode = (claims: unknown, padded = false) => {
  const text = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return padded ? text.padEnd(Math.ceil(text.length / 4) * 4, '=') : text;
};
const headers = (value?: string) =>
  new Headers(value === undefined ? {} : { [HEADER]: value });
const claims = {
  user_id: 'u1',
  iss: 'https://securetoken.google.com/p',
  email: '',
};

describe('gatewayVerifier', () => {
  const verifier = gatewayVerifier({ header: HEADER, firebaseProjectId: 'p' });

  test('no header: anonymous', async () => {
    expect(await verifier.verify(headers())).toBeNull();
  });

  test('claims, unpadded or padded; an empty email is left out', async () => {
    expect(await verifier.verify(headers(encode(claims)))).toEqual({
      userId: 'u1',
    });
    expect(await verifier.verify(headers(encode(claims, true)))).toEqual({
      userId: 'u1',
    });
  });

  test('optional claims come along', async () => {
    expect(
      await verifier.verify(
        headers(
          encode({
            ...claims,
            email: 'a@example.com',
            name: 'Sam',
            picture: 'https://p',
          }),
        ),
      ),
    ).toEqual({
      userId: 'u1',
      email: 'a@example.com',
      name: 'Sam',
      picture: 'https://p',
    });
  });

  test('another project: invalid credentials', async () => {
    await expect(
      verifier.verify(
        headers(encode({ ...claims, iss: 'https://securetoken.google.com/q' })),
      ),
    ).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  test('without a project, any issuer', async () => {
    const open = gatewayVerifier({ header: HEADER });
    expect(
      await open.verify(
        headers(encode({ ...claims, iss: 'https://securetoken.google.com/q' })),
      ),
    ).toEqual({ userId: 'u1' });
  });

  test('bad claims: invalid credentials', async () => {
    for (const value of [
      'not-json',
      encode({ iss: claims.iss }),
      encode({ user_id: '', iss: claims.iss }),
      encode({ user_id: 'u1' }),
      encode([1]),
      '',
    ]) {
      await expect(
        verifier.verify(headers(value)),
        value,
      ).rejects.toBeInstanceOf(InvalidCredentialsError);
    }
  });
});
