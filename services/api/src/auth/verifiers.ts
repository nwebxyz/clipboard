import type { AuthConfig } from '@clipboard/config/server';
import { firebaseVerifier } from './firebase';
import { gatewayVerifier } from './gateway';
import type { IdentityVerifier } from './identity';

/** AUTH_VERIFIER's verifier, or null with login off. */
export function verifierFor(auth: AuthConfig): IdentityVerifier | null {
  if (auth.provider === 'none') return null;
  if (auth.verifier === 'gateway') {
    return gatewayVerifier({
      header: auth.gatewayHeader,
      firebaseProjectId: auth.firebaseProjectId,
    });
  }
  return firebaseVerifier({ projectId: auth.firebaseProjectId });
}
