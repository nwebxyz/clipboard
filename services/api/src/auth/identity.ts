/*
 * Who is logged in. AUTH_VERIFIER picks how a login is checked (firebase or
 * gateway); with AUTH_PROVIDER=none there's no verifier and every caller is
 * anonymous.
 */

export interface Identity {
  readonly userId: string;
  readonly email?: string;
  readonly name?: string;
  readonly picture?: string;
}

export interface IdentityVerifier {
  /**
   * The verified identity, or null when the request carries no credentials.
   * Throws InvalidCredentialsError when credentials are present but invalid
   * or expired; any other error means they couldn't be checked.
   */
  verify(headers: Headers): Promise<Identity | null>;
}

/** Credentials were sent but don't hold: the caller should log in again. */
export class InvalidCredentialsError extends Error {
  constructor(message = 'Invalid credentials') {
    super(message);
    this.name = 'InvalidCredentialsError';
  }
}
