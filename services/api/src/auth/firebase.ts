import {
  type Identity,
  type IdentityVerifier,
  InvalidCredentialsError,
} from './identity';

/** The part of a decoded Firebase ID token the API reads. */
interface DecodedToken {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}

type VerifyIdToken = (token: string) => Promise<DecodedToken>;

/**
 * AUTH_VERIFIER=firebase: checks `Authorization: Bearer <Firebase ID token>`
 * with the Firebase Admin SDK. It needs only the project ID: the SDK fetches
 * Google's public keys, no service account. Tests pass `verifyIdToken`.
 */
export function firebaseVerifier(
  options: { projectId: string } | { verifyIdToken: VerifyIdToken },
): IdentityVerifier {
  const verifyIdToken =
    'verifyIdToken' in options
      ? options.verifyIdToken
      : adminVerifier(options.projectId);

  return {
    async verify(headers) {
      const authorization = headers.get('authorization');
      if (authorization === null) {
        return null;
      }
      const token = /^Bearer (\S+)$/.exec(authorization)?.[1];
      if (token === undefined) {
        throw new InvalidCredentialsError();
      }
      let decoded: DecodedToken;
      try {
        decoded = await verifyIdToken(token);
      } catch (err) {
        if (isRefusal(err)) {
          throw new InvalidCredentialsError();
        }
        throw err;
      }
      return identity(decoded);
    },
  };
}

/** Firebase's `auth/*` errors are about the token, except its own failure. */
function isRefusal(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return (
    typeof code === 'string' &&
    code.startsWith('auth/') &&
    code !== 'auth/internal-error'
  );
}

function identity(token: DecodedToken): Identity {
  return {
    userId: token.uid,
    ...(token.email ? { email: token.email } : {}),
    ...(token.name ? { name: token.name } : {}),
    ...(token.picture ? { picture: token.picture } : {}),
  };
}

/** Loads the Admin SDK on first use, so an API without login never does. */
function adminVerifier(projectId: string): VerifyIdToken {
  let auth: Promise<{ verifyIdToken: VerifyIdToken }> | undefined;
  return async (token) => {
    auth ??= (async () => {
      const { initializeApp, getApps } = await import('firebase-admin/app');
      const { getAuth } = await import('firebase-admin/auth');
      const name = 'clipboard-api';
      const app =
        getApps().find((a) => a.name === name) ??
        initializeApp({ projectId }, name);
      return getAuth(app);
    })();
    return (await auth).verifyIdToken(token);
  };
}
