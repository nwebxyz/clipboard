import type { ServerConfig } from '@clipboard/config/server';
import { createContextValues } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { lastEntryIpResolver } from '../net/ip';
import { callerGate, type PipelineDeps, requestInfoKey } from '../pipeline';
import { BLOB_ROUTE } from '../storage/disk';
import type { BlobRoutes } from '../storage/diskRoutes';
import { BLOB_CORS, handleCors, RPC_CORS } from './cors';
import { storeFailures } from './failures';
import { answerHealth, isHealthCheck } from './health';
import { proxySecretCheck } from './proxy';
import { registerServices, type Services } from './routes';

export interface ApiServerOptions {
  readonly config: ServerConfig;
  readonly services: Services;
  readonly deps: Omit<PipelineDeps, 'rateLimits' | 'defaultTier'>;
  /** With STORAGE_DRIVER=disk, what serves the signed URLs. */
  readonly blobRoutes?: BlobRoutes;
}

/**
 * The API's HTTP server, not yet listening: GET /health, which needs nothing;
 * then, with TRUSTED_PROXY_SECRET, a plain 403 for any request without it;
 * then CORS, then Connect with the per-call pipeline as its request gate (a
 * refused call's body is never read) and request bodies capped at
 * REQUEST_MAX_SIZE once decompressed. Login is on when there's a verifier.
 * With `blobRoutes`, requests under /blobs/ go there instead: of the pipeline
 * only BLOCKED_IPS applies, since a signed URL is the credential, as on S3.
 */
export function createApiServer({
  config,
  services,
  deps,
  blobRoutes,
}: ApiServerOptions): Server {
  const ipHeader = config.trustedIpHeader?.toLowerCase();
  const handler = connectNodeAdapter({
    routes: (router) =>
      registerServices(router, services, deps.verifier !== null),
    requestGate: callerGate({
      ...deps,
      rateLimits: config.rateLimits,
      defaultTier: config.defaultTier,
    }),
    interceptors: [storeFailures],
    readMaxBytes: config.requestMaxSize,
    contextValues: (req) => {
      const values = createContextValues();
      values.set(requestInfoKey, {
        socketAddress: req.socket.remoteAddress,
        ipHeader: ipHeader === undefined ? undefined : req.headers[ipHeader],
      });
      return values;
    },
  });
  const cors = {
    origins: new Set(config.corsOrigins),
    maxAge: config.corsPreflightMaxAge,
  };
  const ipResolver = deps.ipResolver ?? lastEntryIpResolver;
  const isBlocked = (req: IncomingMessage): boolean => {
    const ip = ipResolver.resolve({
      headerValue: ipHeader === undefined ? undefined : req.headers[ipHeader],
      socketAddress: req.socket.remoteAddress,
    });
    return ip === undefined || deps.blocklist.isBlocked(ip);
  };
  const fromTrustedProxy =
    config.trustedProxy === undefined
      ? () => true
      : proxySecretCheck(config.trustedProxy);
  const server = createServer((req, res) => {
    if (isHealthCheck(req)) {
      answerHealth(res);
      return;
    }
    if (!fromTrustedProxy(req)) {
      forbidden(res);
      return;
    }
    const isBlob =
      blobRoutes !== undefined && req.url?.startsWith(BLOB_ROUTE) === true;
    if (handleCors(req, res, cors, isBlob ? BLOB_CORS : RPC_CORS)) {
      return;
    }
    if (!isBlob) {
      handler(req, res);
    } else if (isBlocked(req)) {
      forbidden(res);
    } else {
      blobRoutes(req, res);
    }
  });
  if (blobRoutes !== undefined) {
    // Node ends a request that takes longer than this, and a part on a slow
    // line can: it gets as long as its URL is valid.
    server.requestTimeout = Math.max(
      server.requestTimeout,
      config.items.uploadUrlTtl,
    );
  }
  // A connection with nothing moving for PRESENCE_TTL is closed: a client
  // that stops reading would otherwise keep its stream (and its bus listener)
  // after its presence record expired and freed its place under
  // STREAM_MAX_PER_IP. A healthy stream writes every third of it.
  server.setTimeout(config.presence.ttl);
  return server;
}

/**
 * A plain 403: no body, no CORS headers. The connection closes after it, or
 * Node would read the refused request's body to the end to reuse it.
 */
function forbidden(res: ServerResponse): void {
  res.writeHead(403, { 'content-length': '0', connection: 'close' }).end();
}
