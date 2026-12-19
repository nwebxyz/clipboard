import type { Milliseconds } from '@clipboard/config';
import { cors } from '@connectrpc/connect';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DEVICE_SECRET_HEADER } from '../auth/device';

/*
 * CORS for the web app: origins in CORS_ORIGINS, matched exactly.
 */

/** What browsers may send to some routes, and read from their answers. */
export interface CorsRules {
  readonly methods: string;
  readonly headers: string;
  readonly exposed: string;
}

/** The RPCs: Connect's headers plus the device secret and the login token. */
export const RPC_CORS: CorsRules = {
  methods: cors.allowedMethods.join(', '),
  headers: [...cors.allowedHeaders, DEVICE_SECRET_HEADER, 'Authorization'].join(
    ', ',
  ),
  exposed: cors.exposedHeaders.join(', '),
};

/** The signed URLs of STORAGE_DRIVER=disk, as a bucket would have them. */
export const BLOB_CORS: CorsRules = {
  methods: 'GET, PUT',
  headers: 'Content-Type, Range',
  exposed: 'Accept-Ranges, Content-Length, Content-Range',
};

export interface CorsOptions {
  /** CORS_ORIGINS. */
  readonly origins: ReadonlySet<string>;
  /** CORS_PREFLIGHT_MAX_AGE. */
  readonly maxAge: Milliseconds;
}

/**
 * Sets the CORS headers for an allowed origin. Answers a preflight itself
 * (204) and returns true; otherwise returns false for the route to handle.
 */
export function handleCors(
  req: IncomingMessage,
  res: ServerResponse,
  { origins, maxAge }: CorsOptions,
  rules: CorsRules,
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
      res.setHeader('Access-Control-Allow-Methods', rules.methods);
      res.setHeader('Access-Control-Allow-Headers', rules.headers);
      res.setHeader(
        'Access-Control-Max-Age',
        String(Math.floor(maxAge / 1000)),
      );
    }
    res.writeHead(204).end();
    return true;
  }
  if (allowed) {
    res.setHeader('Access-Control-Expose-Headers', rules.exposed);
  }
  return false;
}
