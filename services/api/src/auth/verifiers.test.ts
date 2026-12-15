import { expect, test } from 'vitest';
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
