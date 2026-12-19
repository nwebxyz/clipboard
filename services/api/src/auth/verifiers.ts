import type { AuthConfig } from '@clipboard/config/server';
import { firebaseVerifier } from './firebase';
import { gatewayVerifier } from './gateway';
import type { IdentityVerifier } from './identity';

/** AUTH_VERIFIER's verifier, or null with login off. */
export function verifierFor(auth: AuthConfig): IdentityVerifier | null {
  if (auth.provider === 'none') {
    return null;
  }
  if (auth.provider !== 'firebase') {
    throw unsupported('AUTH_PROVIDER', auth);
  }
  if (auth.verifier === 'gateway') {
    return gatewayVerifier({
      header: auth.gatewayHeader,
      firebaseProjectId: auth.firebaseProjectId,
    });
  }
  if (auth.verifier === 'firebase') {
    return firebaseVerifier({ projectId: auth.firebaseProjectId });
  }
  // Config lets through only the values above; this catches one added there
  // but not here (and fails typechecking until it is).
  throw unsupported('AUTH_VERIFIER', auth);
}

function unsupported(
  name: 'AUTH_PROVIDER' | 'AUTH_VERIFIER',
  auth: never,
): Error {
  const value = (auth as Record<string, unknown>)[
    name === 'AUTH_PROVIDER' ? 'provider' : 'verifier'
  ];
  return new Error(`${name} "${String(value)}" is not supported`);
}
