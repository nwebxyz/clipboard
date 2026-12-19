import type { Milliseconds } from '@clipboard/config';
import { cors } from '@connectrpc/connect';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DEVICE_SECRET_HEADER } from '../auth/device';

/*
 * CORS for the web app: origins in CORS_ORIGINS, matched exactly. Browsers
 * may send Connect's headers plus the device secret and the login token.
 */

const ALLOW_HEADERS = [
  ...cors.allowedHeaders,
  DEVICE_SECRET_HEADER,
  'Authorization',
].join(', ');
const ALLOW_METHODS = cors.allowedMethods.join(', ');
const EXPOSE_HEADERS = cors.exposedHeaders.join(', ');

export interface CorsOptions {
  /** CORS_ORIGINS. */
  readonly origins: ReadonlySet<string>;
  /** CORS_PREFLIGHT_MAX_AGE. */
  readonly maxAge: Milliseconds;
}

/**
 * Sets the CORS headers for an allowed origin. Answers a preflight itself
 * (204) and returns true; otherwise returns false for Connect to handle.
 */
export function handleCors(
  req: IncomingMessage,
  res: ServerResponse,
  { origins, maxAge }: CorsOptions,
): boolean {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    res.setHeader('Vary', 'Origin');
  }
  const allowed = origin !== undefined && origins.has(origin);
  const preflight =
    req.method === 'OPTIONS' &&
    req.headers['access-control-request-method'] !== undefined;

  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  if (preflight) {
    if (allowed) {
      res.setHeader('Access-Control-Allow-Methods', ALLOW_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOW_HEADERS);
      res.setHeader(
        'Access-Control-Max-Age',
        String(Math.floor(maxAge / 1000)),
      );
    }
    res.writeHead(204).end();
    return true;
  }
  if (allowed) {
    res.setHeader('Access-Control-Expose-Headers', EXPOSE_HEADERS);
  }
  return false;
}
