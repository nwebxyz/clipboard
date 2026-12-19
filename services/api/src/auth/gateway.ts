import {
  type Identity,
  type IdentityVerifier,
  InvalidCredentialsError,
} from './identity';

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * AUTH_VERIFIER=gateway: an API gateway already verified the Firebase token
 * and forwards its claims as base64url JSON in `header`. The API trusts it
 * without a signature, so it must be reachable through the gateway only
 * (services/api/CLAUDE.md). With a project ID, the issuer must be that
 * project's.
 */
export function gatewayVerifier(options: {
  header: string;
  firebaseProjectId?: string;
}): IdentityVerifier {
  const issuer =
    options.firebaseProjectId === undefined
      ? undefined
      : `https://securetoken.google.com/${options.firebaseProjectId}`;

  return {
    async verify(headers) {
      const value = headers.get(options.header);
      if (value === null) {
        return null;
      }
      const claims = decode(value);
      const userId = claims['user_id'];
      const iss = claims['iss'];
      if (typeof userId !== 'string' || userId === '') {
        throw new InvalidCredentialsError();
      }
      if (typeof iss !== 'string' || (issuer !== undefined && iss !== issuer)) {
        throw new InvalidCredentialsError();
      }
      return {
        userId,
        ...optionalClaim('email', claims['email']),
        ...optionalClaim('name', claims['name']),
        ...optionalClaim('picture', claims['picture']),
      };
    },
  };
}

/** Unpadded base64url first; a padded value has its `=` dropped. */
function decode(value: string): Record<string, unknown> {
  const text = value.replace(/=+$/, '');
  if (text === '' || !BASE64URL.test(text)) {
    throw new InvalidCredentialsError();
  }
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidCredentialsError();
  }
  if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) {
    throw new InvalidCredentialsError();
  }
  return claims as Record<string, unknown>;
}

function optionalClaim(
  name: keyof Omit<Identity, 'userId'>,
  value: unknown,
): Partial<Identity> {
  return typeof value === 'string' && value !== '' ? { [name]: value } : {};
}
