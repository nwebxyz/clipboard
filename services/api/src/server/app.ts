import type { ServerConfig } from '@clipboard/config';
import { createContextValues } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { createServer, type Server } from 'node:http';
import {
  callerInterceptor,
  type PipelineDeps,
  requestInfoKey,
} from '../pipeline';
import { handleCors } from './cors';
import { registerServices, type Services } from './routes';

export interface ApiServerOptions {
  readonly config: ServerConfig;
  readonly services: Services;
  readonly deps: Omit<PipelineDeps, 'rateLimits' | 'defaultTier'>;
}

/**
 * The API's HTTP server, not yet listening: CORS, then Connect with the
 * per-call pipeline on every RPC. Login is on when there's a verifier.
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
    interceptors: [
      callerInterceptor({
        ...deps,
        rateLimits: config.rateLimits,
        defaultTier: config.defaultTier,
      }),
    ],
    contextValues: (req) => {
      const values = createContextValues();
      values.set(requestInfoKey, {
        socketAddress: req.socket.remoteAddress,
        ipHeader: ipHeader === undefined ? undefined : req.headers[ipHeader],
      });
      return values;
    },
  });
  const origins = new Set(config.corsOrigins);
  return createServer((req, res) => {
    if (handleCors(req, res, origins)) return;
    handler(req, res);
  });
}
