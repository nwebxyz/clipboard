import type { IncomingMessage, ServerResponse } from 'node:http';

/*
 * GET /health: 200 while the server answers, for a platform's probes and a
 * load balancer's monitor, which send neither a device secret nor the trusted
 * proxy's. It checks nothing else (Redis, the database): restarting an
 * instance that can't reach them wouldn't help. Not /healthz: Cloud Run keeps
 * paths ending in z on its public URL.
 */

export const HEALTH_PATH = '/health';

/** GET or HEAD /health, with any query. */
export function isHealthCheck(req: IncomingMessage): boolean {
  return (
    (req.method === 'GET' || req.method === 'HEAD') &&
    req.url?.split('?', 1)[0] === HEALTH_PATH
  );
}

export function answerHealth(res: ServerResponse): void {
  res
    .writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': '2',
      'cache-control': 'no-store',
    })
    .end('ok');
}
