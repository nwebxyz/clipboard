import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { errorName, log } from '../log';
import { BLOB_ROUTE, type DiskStorage, isGone } from './disk';

/*
 * The signed URLs of STORAGE_DRIVER=disk, as S3 would answer them: PUT one
 * part, GET the blob or one byte range of it. The signature is the only
 * credential. The body is ciphertext someone else chose, served from the
 * API's own origin, so a browser must never show it: it's sent as a nameless
 * download of unknown type.
 *
 * A refusal doesn't close the connection: a browser still sending a part
 * would see a dropped connection instead of the status, and Node reads the
 * rest of the body away by itself.
 */

export type BlobRoutes = (req: IncomingMessage, res: ServerResponse) => void;

export function diskRoutes(disk: DiskStorage): BlobRoutes {
  return (req, res) => {
    handle(disk, req, res).catch((err: unknown) => {
      if (tabLeft(err)) {
        res.destroy();
        return;
      }
      // The disk failed. Never the URL: it's a credential.
      log.error('blob request failed', { error: errorName(err) });
      if (res.headersSent) {
        res.destroy();
      } else {
        req.resume();
        answer(res, 500);
      }
    });
  };
}

/** The connection closed before the body, or the answer, was through. */
const tabLeft = (err: unknown): boolean =>
  ['ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(
    (err as NodeJS.ErrnoException | undefined)?.code ?? '',
  );

function answer(
  res: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-length': '0', ...headers }).end();
}

async function handle(
  disk: DiskStorage,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'PUT' && req.method !== 'GET') {
    answer(res, 405, { allow: 'GET, PUT' });
    return;
  }
  const [path = '', query = ''] = (req.url ?? '').split('?', 2);
  const grant = disk.verify(
    req.method,
    path.slice(BLOB_ROUTE.length),
    new URLSearchParams(query),
  );
  if (grant === undefined) {
    answer(res, 403);
    return;
  }
  try {
    if (grant.method === 'PUT') {
      const length = req.headers['content-length'];
      if (length === undefined) {
        answer(res, 411);
      } else if (Number(length) !== grant.size) {
        answer(res, 400);
      } else {
        // When writing fails, the request stays open for the answer.
        const body = req.iterator({ destroyOnReturn: false });
        answer(res, (await disk.writePart(grant, body)) ? 200 : 400);
      }
      return;
    }
    await download(disk, grant.key, req, res);
  } catch (err) {
    if (!isGone(err)) {
      throw err;
    }
    answer(res, 404);
  }
}

async function download(
  disk: DiskStorage,
  key: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const file = await disk.openObject(key);
  try {
    const { size } = await file.stat();
    const range = rangeOf(req.headers.range, size);
    if (range === 'unsatisfiable') {
      answer(res, 416, { 'content-range': `bytes */${size}` });
      return;
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    res.writeHead(range === undefined ? 200 : 206, {
      'content-type': 'application/octet-stream',
      'content-length': String(end - start + 1),
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'accept-ranges': 'bytes',
      ...(range === undefined
        ? {}
        : { 'content-range': `bytes ${start}-${end}/${size}` }),
    });
    await pipeline(
      file.createReadStream({ start, end, autoClose: false }),
      res,
    );
  } finally {
    await file.close();
  }
}

/**
 * The one range a Range header asks for, as RFC 9110 reads it. Undefined: the
 * whole blob (no header, one that isn't understood, or several ranges).
 */
export function rangeOf(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (match === null || (match[1] === '' && match[2] === '')) {
    return undefined;
  }
  if (match[1] === '') {
    const last = Math.min(Number(match[2]), size);
    return last === 0 ? 'unsatisfiable' : { start: size - last, end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Number(match[2]);
  if (end < start && match[2] !== '') {
    return undefined;
  }
  return start >= size
    ? 'unsatisfiable'
    : { start, end: Math.min(end, size - 1) };
}
