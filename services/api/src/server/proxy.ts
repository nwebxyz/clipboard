import type { ServerConfig } from '@clipboard/config/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/*
 * TRUSTED_PROXY_SECRET: the proxy in front of the API adds a secret to every
 * request it forwards, and the API refuses requests without it. Otherwise a
 * caller who reaches the API another way (a platform's own public URL) skips
 * the proxy and sends any TRUSTED_IP_HEADER it likes, with fresh per-IP
 * limits on every call. The secret is compared in constant time and never
 * logged.
 */

/** Whether a request carries the trusted proxy's secret. */
export type ProxySecretCheck = (req: IncomingMessage) => boolean;

export function proxySecretCheck({
  secret,
  header,
}: NonNullable<ServerConfig['trustedProxy']>): ProxySecretCheck {
  const name = header.toLowerCase();
  const expected = digest(secret);
  return (req) => {
    // Sent twice, a header comes joined into one value, which won't match.
    const value = req.headers[name];
    return (
      typeof value === 'string' && timingSafeEqual(digest(value), expected)
    );
  };
}

/**
 * Both sides are hashed first: timingSafeEqual needs values of one length,
 * and comparing hashes doesn't tell how long the secret is.
 */
const digest = (value: string): Buffer =>
  createHash('sha256').update(value).digest();
