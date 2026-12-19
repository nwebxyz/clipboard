import {
  createHash,
  createHmac,
  createVerify,
  type KeyObject,
  randomBytes,
} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/*
 * A stand-in for S3 and for Google Cloud Storage, as far as the drivers use
 * them. It checks signed URLs for real (signature, signed headers, expiry),
 * asks for an Authorization header on every other call without checking it,
 * and cuts every list into pages of two. Both services speak the same XML for
 * multipart uploads; Google's library uses JSON for objects.
 */

export const STUB_BUCKET = 'clipboard-test';
const PAGE = 2;

export type StubKeys =
  | { readonly service: 's3'; readonly secretAccessKey: string }
  | { readonly service: 'gcs'; readonly publicKey: KeyObject };

export interface StubRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: IncomingMessage['headers'];
}

export interface BucketStub {
  readonly url: string;
  readonly requests: readonly StubRequest[];
  /** Answers the next request that `matches` with this status. */
  failOnce(matches: (r: StubRequest) => boolean, status: number): void;
  close(): Promise<void>;
}

interface Stored {
  readonly key: string;
  readonly at: string;
}

export async function startBucketStub(keys: StubKeys): Promise<BucketStub> {
  const objects = new Map<string, Stored & { body: Buffer }>();
  const uploads = new Map<string, Stored & { parts: Map<number, Buffer> }>();
  const requests: StubRequest[] = [];
  let failing: [(r: StubRequest) => boolean, number] | undefined;

  const server = createServer((req, res) => {
    handle(req, res).catch(() => res.writeHead(500).end());
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const body = await read(req);
    const url = new URL(req.url!, 'http://stub');
    const { pathname: path, searchParams: query } = url;
    const method = req.method!;
    const seen = { method, path, query, headers: req.headers };
    requests.push(seen);

    const xml = (status: number, text: string) =>
      res
        .writeHead(status, { 'content-type': 'application/xml' })
        .end(text === '' ? '' : `<?xml version="1.0"?>${text}`);
    const error = (status: number, code: string) =>
      xml(status, `<Error><Code>${code}</Code></Error>`);

    if (failing?.[0](seen) === true) {
      const status = failing[1];
      failing = undefined;
      return error(status, 'AccessDenied');
    }
    const signed =
      query.has('X-Amz-Signature') || query.has('X-Goog-Signature');
    if (
      signed
        ? !isSigned(keys, req, url)
        : req.headers.authorization === undefined
    ) {
      return error(403, 'SignatureDoesNotMatch');
    }
    if (path.startsWith('/storage/v1/')) {
      return json(method, path, query, res);
    }

    const root = `/${STUB_BUCKET}`;
    if (path !== root && !path.startsWith(`${root}/`)) {
      return error(404, 'NoSuchBucket');
    }
    const key = path.slice(root.length + 1);
    if (key === '') {
      return query.has('uploads')
        ? xml(200, listUploads(query))
        : xml(200, listObjects(query));
    }
    if (method === 'POST' && query.has('uploads')) {
      const id = randomBytes(8).toString('hex');
      uploads.set(id, {
        key,
        parts: new Map(),
        at: new Date().toISOString(),
      });
      return xml(
        200,
        `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      );
    }
    const uploadId = query.get('uploadId');
    if (uploadId !== null) {
      const upload = uploads.get(uploadId);
      if (upload === undefined || upload.key !== key) {
        return error(404, 'NoSuchUpload');
      }
      switch (method) {
        case 'PUT':
          upload.parts.set(Number(query.get('partNumber')), body);
          return res.writeHead(200, { etag: tagOf(body) }).end();
        case 'GET':
          return xml(200, listParts(upload.parts, query));
        case 'DELETE':
          uploads.delete(uploadId);
          return res.writeHead(204).end();
        case 'POST': {
          const named = body.toString().match(/<Part>.*?<\/Part>/gs) ?? [];
          const parts = named.map((text) => {
            const part = /<PartNumber>(\d+)</.exec(text)?.[1];
            const tag = /<ETag>(.*?)</.exec(text)?.[1];
            const stored = upload.parts.get(Number(part));
            return stored !== undefined &&
              tag?.replaceAll('&quot;', '"') === tagOf(stored)
              ? stored
              : undefined;
          });
          if (parts.length === 0 || parts.includes(undefined)) {
            return error(400, 'InvalidPart');
          }
          uploads.delete(uploadId);
          objects.set(key, {
            key,
            at: upload.at,
            body: Buffer.concat(parts as Buffer[]),
          });
          return xml(
            200,
            `<CompleteMultipartUploadResult><Key>${key}</Key></CompleteMultipartUploadResult>`,
          );
        }
      }
    }
    const object = objects.get(key);
    if (method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    if (object === undefined) {
      return error(404, 'NoSuchKey');
    }
    if (method === 'HEAD') {
      return res.writeHead(200, { 'content-length': object.body.length }).end();
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    return range === null
      ? res.writeHead(200).end(object.body)
      : res
          .writeHead(206)
          .end(object.body.subarray(Number(range[1]), Number(range[2]) + 1));
  }

  /** Google's JSON API: list, metadata and delete. */
  function json(
    method: string,
    path: string,
    query: URLSearchParams,
    res: ServerResponse,
  ) {
    const answer = (status: number, value?: unknown) =>
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(value === undefined ? '' : JSON.stringify(value));
    const root = `/storage/v1/b/${STUB_BUCKET}/o`;
    const described = (o: Stored & { body: Buffer }) => ({
      name: o.key,
      size: String(o.body.length),
      timeCreated: o.at,
    });
    if (path === root) {
      const { page, next } = pageOf(
        matching(objects.values(), query),
        query.get('pageToken'),
        (o) => o.key,
      );
      return answer(200, { items: page.map(described), nextPageToken: next });
    }
    const object = objects.get(decodeURIComponent(path.slice(root.length + 1)));
    if (object === undefined) {
      return answer(404, { error: { code: 404, message: 'No such object' } });
    }
    if (method === 'DELETE') {
      objects.delete(object.key);
      return answer(204);
    }
    return answer(200, described(object));
  }

  function listObjects(query: URLSearchParams): string {
    const { page, next } = pageOf(
      matching(objects.values(), query),
      query.get('continuation-token'),
      (o) => o.key,
    );
    const contents = page.map(
      (o) =>
        `<Contents><Key>${o.key}</Key><LastModified>${o.at}</LastModified><Size>${o.body.length}</Size></Contents>`,
    );
    return `<ListBucketResult><IsTruncated>${next !== undefined}</IsTruncated>${
      next === undefined
        ? ''
        : `<NextContinuationToken>${next}</NextContinuationToken>`
    }${contents.join('')}</ListBucketResult>`;
  }

  function listUploads(query: URLSearchParams): string {
    const all = [...uploads].map(([id, u]) => ({ id, ...u }));
    const after = query.get('key-marker');
    const { page, next } = pageOf(
      matching(all, query),
      after === null ? null : `${after} ${query.get('upload-id-marker')}`,
      (u) => `${u.key} ${u.id}`,
    );
    const [key, id] = next?.split(' ') ?? [];
    return `<ListMultipartUploadsResult><IsTruncated>${next !== undefined}</IsTruncated>${
      next === undefined
        ? ''
        : `<NextKeyMarker>${key}</NextKeyMarker><NextUploadIdMarker>${id}</NextUploadIdMarker>`
    }${page
      .map(
        (u) =>
          `<Upload><Key>${u.key}</Key><UploadId>${u.id}</UploadId><Initiated>${u.at}</Initiated></Upload>`,
      )
      .join('')}</ListMultipartUploadsResult>`;
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    failOnce(matches, status) {
      failing = [matches, status];
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function matching<T extends Stored>(
  all: Iterable<T>,
  query: URLSearchParams,
): T[] {
  const prefix = query.get('prefix') ?? '';
  return [...all].filter((x) => x.key.startsWith(prefix));
}

/** The entries after `after`, at most PAGE of them, in the order of their names. */
function pageOf<T>(
  all: T[],
  after: string | null,
  nameOf: (item: T) => string,
): { page: T[]; next?: string } {
  const rest = all
    .sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1))
    .filter((x) => after === null || nameOf(x) > after);
  const page = rest.slice(0, PAGE);
  return rest.length > PAGE ? { page, next: nameOf(page.at(-1)!) } : { page };
}

function listParts(
  parts: ReadonlyMap<number, Buffer>,
  query: URLSearchParams,
): string {
  const after = Number(query.get('part-number-marker') ?? 0);
  const rest = [...parts]
    .sort(([a], [b]) => a - b)
    .filter(([part]) => part > after);
  const page = rest.slice(0, PAGE);
  // On the last page the marker is 0, as MinIO has it; others leave it out.
  return `<ListPartsResult><IsTruncated>${rest.length > PAGE}</IsTruncated><NextPartNumberMarker>${
    rest.length > PAGE ? page.at(-1)![0] : 0
  }</NextPartNumberMarker>${page
    .map(
      ([part, body]) =>
        `<Part><PartNumber>${part}</PartNumber><ETag>${tagOf(body).replaceAll('"', '&quot;')}</ETag><Size>${body.length}</Size></Part>`,
    )
    .join('')}</ListPartsResult>`;
}

const tagOf = (body: Buffer): string =>
  `"${createHash('md5').update(body).digest('hex')}"`;

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

// ── Signatures ──────────────────────────────────────────────────────────────

const encode = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const hmac = (key: string | Buffer, text: string): Buffer =>
  createHmac('sha256', key).update(text).digest();

/** AWS Signature Version 4, and Google's V4, which is the same with its own names and an RSA key. */
function isSigned(keys: StubKeys, req: IncomingMessage, url: URL): boolean {
  const name = keys.service === 's3' ? 'X-Amz' : 'X-Goog';
  const get = (part: string) => url.searchParams.get(`${name}-${part}`) ?? '';
  const signature = get('Signature');
  const date = get('Date');
  const at = Date.parse(
    date.replace(
      /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
      '$1-$2-$3T$4:$5:$6Z',
    ),
  );
  if (!(Date.now() < at + Number(get('Expires')) * 1000)) {
    return false;
  }
  const query = [...url.searchParams]
    .filter(([key]) => key !== `${name}-Signature`)
    .map(([key, value]) => `${encode(key)}=${encode(value)}`)
    .sort()
    .join('&');
  const signedHeaders = get('SignedHeaders');
  const headers = signedHeaders.split(';').map((header) => {
    const value = String(req.headers[header] ?? '');
    // Google's library signs the host without its port.
    return `${header}:${
      keys.service === 'gcs' && header === 'host'
        ? value.replace(/:\d+$/, '')
        : value
    }\n`;
  });
  const canonical = [
    req.method,
    url.pathname,
    query,
    headers.join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const scope = get('Credential').split('/').slice(1);
  const toSign = [
    get('Algorithm'),
    date,
    scope.join('/'),
    createHash('sha256').update(canonical).digest('hex'),
  ].join('\n');
  if (keys.service === 'gcs') {
    return createVerify('RSA-SHA256')
      .update(toSign)
      .verify(keys.publicKey, signature, 'hex');
  }
  const key = scope.reduce<string | Buffer>(
    (k, part) => hmac(k, part),
    `AWS4${keys.secretAccessKey}`,
  );
  return hmac(key, toSign).toString('hex') === signature;
}

/** A server that takes every request and never answers. */
export async function startSilentServer(): Promise<{
  url: string;
  close(): Promise<void>;
}> {
  const server = createServer(() => {});
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
