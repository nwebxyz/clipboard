import { expect, test } from 'vitest';
import type { AuthConfig } from '@clipboard/config/server';
import { verifierFor } from './verifiers';

test('login off: no verifier', () => {
  expect(verifierFor({ provider: 'none' })).toBeNull();
});

test('gateway: trusts the configured header', async () => {
  const verifier = verifierFor({
    provider: 'firebase',
    verifier: 'gateway',
    gatewayHeader: 'X-User',
  });
  const claims = Buffer.from(
    JSON.stringify({ user_id: 'u1', iss: 'https://securetoken.google.com/p' }),
  ).toString('base64url');
  expect(await verifier!.verify(new Headers({ 'x-user': claims }))).toEqual({
    userId: 'u1',
  });
});

test('firebase: no credentials is anonymous, without loading the SDK', async () => {
  const verifier = verifierFor({
    provider: 'firebase',
    verifier: 'firebase',
    firebaseProjectId: 'p',
  });
  expect(await verifier!.verify(new Headers())).toBeNull();
});

// Config lets through only the verifiers verifierFor knows. One added there
// but not here must fail loudly, not fall back to Firebase.
test('an unsupported AUTH_VERIFIER is refused', () => {
  const auth = {
    provider: 'firebase',
    verifier: 'oidc',
    firebaseProjectId: 'p',
  } as unknown as AuthConfig;
  expect(() => verifierFor(auth)).toThrow(
    'AUTH_VERIFIER "oidc" is not supported',
  );
});

test('an unsupported AUTH_PROVIDER is refused', () => {
  const auth = { provider: 'oidc' } as unknown as AuthConfig;
  expect(() => verifierFor(auth)).toThrow(
    'AUTH_PROVIDER "oidc" is not supported',
  );
});
