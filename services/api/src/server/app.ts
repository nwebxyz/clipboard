import type { ServerConfig } from '@clipboard/config/server';
import { createContextValues } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { createServer, type Server } from 'node:http';
import { callerGate, type PipelineDeps, requestInfoKey } from '../pipeline';
import { handleCors } from './cors';
import { storeFailures } from './failures';
import { registerServices, type Services } from './routes';

export interface ApiServerOptions {
  readonly config: ServerConfig;
  readonly services: Services;
  readonly deps: Omit<PipelineDeps, 'rateLimits' | 'defaultTier'>;
}

/**
 * The API's HTTP server, not yet listening: CORS, then Connect with the
 * per-call pipeline as its request gate (a refused call's body is never read)
 * and request bodies capped at REQUEST_MAX_SIZE once decompressed. Login is
 * on when there's a verifier.
 */
export function createApiServer({
  config,
  services,
  deps,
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
  const server = createServer((req, res) => {
    if (handleCors(req, res, cors)) {
      return;
    }
    handler(req, res);
  });
  // A connection with nothing moving for PRESENCE_TTL is closed: a client
  // that stops reading would otherwise keep its stream (and its bus listener)
  // after its presence record expired and freed its place under
  // STREAM_MAX_PER_IP. A healthy stream writes every third of it.
  server.setTimeout(config.presence.ttl);
  return server;
}
