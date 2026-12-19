import { create, type DescService } from '@bufbuild/protobuf';
import { PRESENCE_TTL } from '@clipboard/config';
import { loadServerConfig } from '@clipboard/config/server';
import {
  AuthDeviceService,
  DevicesResponseSchema,
  type Event,
  EventSchema,
  PublicDeviceService,
  PublicStreamService,
  UpdatePresenceResponseSchema,
} from '@clipboard/proto-gen';
import {
  type Client,
  createClient,
  type HandlerContext,
  type Interceptor,
} from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import type { AddressInfo } from 'node:net';
import type { PublicCaller } from '../auth/caller';
import { AuthHandler, PublicHandler } from '../auth/handlers';
import {
  type Identity,
  type IdentityVerifier,
  InvalidCredentialsError,
} from '../auth/identity';
import type { Database } from '../db/database';
import { memoryDatabase } from '../db/memory';
import { createIpBlocklist } from '../net/ip';
import type { CallerCheck } from '../pipeline';
import { createApiServer } from '../server/app';
import type { Services } from '../server/routes';
import { createServices } from '../services';
import { deviceCheck } from '../services/device/check';
import { StreamRegistry } from '../services/stream/registry';
import type { BlobRoutes } from '../storage/diskRoutes';
import {
  type BlobExpiryStore,
  memoryBlobExpiryStore,
} from '../stores/blobExpiry';
import {
  type ClipboardIndexStore,
  memoryClipboardIndexStore,
} from '../stores/clipboardIndexes';
import {
  type ClipboardStore,
  memoryClipboardStore,
} from '../stores/clipboards';
import { type CodeStore, memoryCodeStore } from '../stores/codes';
import { type EventBus, memoryEventBus } from '../stores/events';
import { type ItemStore, memoryItemStore } from '../stores/items';
import {
  memoryOpenInviteStore,
  type OpenInviteStore,
} from '../stores/openInvites';
import {
  memoryOpenUploadStore,
  type OpenUploadStore,
} from '../stores/openUploads';
import { memoryPresenceStore, type PresenceStore } from '../stores/presence';
import { flexibleRateLimiter, type RateLimiter } from '../stores/rateLimiter';
import { type MemoryBlobStorage, memoryBlobStorage } from '../stores/storage';
import type { UserStore } from '../stores/users';

/*
 * A real API on a free port with in-memory stores, for tests of the per-call
 * pipeline and of handlers. The caller's IP comes from the `x-test-ip` header
 * (TRUSTED_IP_HEADER), so tests can act from any address.
 */

export const TEST_IP_HEADER = 'x-test-ip';

/**
 * `Bearer user:<id>` → that user; `Bearer down` → the login service fails;
 * any other credentials are invalid.
 */
export const testVerifier: IdentityVerifier = {
  async verify(headers) {
    const authorization = headers.get('authorization');
    if (authorization === null) {
      return null;
    }
    if (authorization === 'Bearer down') {
      throw new Error('login service down');
    }
    const userId = /^Bearer user:(.+)$/.exec(authorization)?.[1];
    if (userId === undefined) {
      throw new InvalidCredentialsError();
    }
    return { userId } satisfies Identity;
  },
};

export interface TestApiOptions {
  /** Env vars over the defaults (TRUSTED_IP_HEADER=x-test-ip). */
  env?: Record<string, string>;
  /** null: login off, no Auth*Service mounted. Default: testVerifier. */
  verifier?: IdentityVerifier | null;
  rateLimiter?: RateLimiter;
  users?: UserStore;
  checks?: CallerCheck[];
  services?: Services;
  /** What STORAGE_DRIVER=disk serves under /blobs/. */
  blobRoutes?: BlobRoutes;
}

export interface TestApi {
  readonly url: string;
  /** How long a request may take (ms), as Node has it. */
  readonly requestTimeout: number;
  /** What `this.caller(ctx)` returned in each stub handler call, in order. */
  readonly callers: PublicCaller[];
  client<T extends DescService>(
    service: T,
    headers?: Record<string, string>,
  ): Client<T>;
  close(): Promise<void>;
}

export async function startTestApi(
  options: TestApiOptions = {},
): Promise<TestApi> {
  const { config } = loadServerConfig({
    TRUSTED_IP_HEADER: TEST_IP_HEADER,
    ...options.env,
  });
  const callers: PublicCaller[] = [];
  const verifier =
    options.verifier === undefined ? testVerifier : options.verifier;
  const server = createApiServer({
    config,
    services: options.services ?? stubServices(callers),
    deps: {
      blocklist: createIpBlocklist(config.blockedIps),
      verifier,
      rateLimiter:
        options.rateLimiter ?? flexibleRateLimiter(config.rateLimits, 'memory'),
      users:
        verifier === null ? null : (options.users ?? memoryDatabase().users),
      checks: options.checks,
    },
    ...(options.blobRoutes === undefined
      ? {}
      : { blobRoutes: options.blobRoutes }),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    requestTimeout: server.requestTimeout,
    callers,
    client(service, headers = {}) {
      const setHeaders: Interceptor = (next) => (req) => {
        for (const [name, value] of Object.entries(headers)) {
          req.header.set(name, value);
        }
        return next(req);
      };
      return createClient(
        service,
        createConnectTransport({
          baseUrl: url,
          httpVersion: '1.1',
          interceptors: [setHeaders],
        }),
      );
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

/** Handlers that record their caller and answer with an empty response. */
function stubServices(callers: PublicCaller[]) {
  class Presence extends PublicHandler {
    async updatePresence(_req: unknown, ctx: HandlerContext) {
      callers.push(this.caller(ctx));
      return create(UpdatePresenceResponseSchema);
    }
  }
  class Stream extends PublicHandler {
    async *subscribe(
      _req: unknown,
      ctx: HandlerContext,
    ): AsyncGenerator<Event> {
      callers.push(this.caller(ctx));
      yield create(EventSchema, {
        event: { case: 'connected', value: { streamId: 's1' } },
      });
    }
  }
  class Devices extends AuthHandler {
    async getDevices(_req: unknown, ctx: HandlerContext) {
      callers.push(this.caller(ctx));
      return create(DevicesResponseSchema);
    }
  }
  return {
    public: [
      { service: PublicDeviceService, impl: new Presence() },
      { service: PublicStreamService, impl: new Stream() },
    ],
    auth: [{ service: AuthDeviceService, impl: new Devices() }],
  };
}

/** The stores the real services run on in a test, all in memory. */
export interface TestStores {
  readonly presence: PresenceStore;
  readonly events: EventBus;
  readonly database: Database;
  readonly clipboards: ClipboardStore;
  readonly codes: CodeStore;
  readonly indexes: ClipboardIndexStore;
  readonly invites: OpenInviteStore;
  readonly items: ItemStore;
  readonly uploads: OpenUploadStore;
  readonly blobs: BlobExpiryStore;
  readonly storage: MemoryBlobStorage;
  /** The per-call limits and the domain's (codes, lookups, joins). */
  readonly rateLimiter: RateLimiter;
}

/** Fresh memory stores; `presenceTtl` is the API's PRESENCE_TTL (the default unless a test sets it). */
export function memoryStores(
  options: { presenceTtl?: number; env?: Record<string, string> } = {},
): TestStores {
  const { config } = loadServerConfig({ ...options.env });
  return {
    presence: memoryPresenceStore(),
    events: memoryEventBus(),
    database: memoryDatabase(),
    clipboards: memoryClipboardStore({
      graceMs: options.presenceTtl ?? PRESENCE_TTL,
    }),
    codes: memoryCodeStore(),
    indexes: memoryClipboardIndexStore(),
    invites: memoryOpenInviteStore(),
    items: memoryItemStore({ endedMs: options.presenceTtl ?? PRESENCE_TTL }),
    uploads: memoryOpenUploadStore(),
    blobs: memoryBlobExpiryStore(),
    storage: memoryBlobStorage(),
    rateLimiter: flexibleRateLimiter(config.rateLimits, 'memory'),
  };
}

/** A test API serving the real services, with the stores it runs on. */
export interface ServicesApi extends TestApi {
  readonly stores: TestStores;
  /** Its open streams: `drain` waits for closed ones to clean up. */
  readonly streams: StreamRegistry;
}

/**
 * A real API serving the real services on `stores` (fresh memory stores by
 * default). Two APIs given the same stores behave like two instances sharing
 * Redis and the database.
 */
export async function startServicesApi(
  options: {
    env?: Record<string, string>;
    verifier?: IdentityVerifier | null;
    stores?: TestStores;
  } = {},
): Promise<ServicesApi> {
  const verifier =
    options.verifier === undefined ? testVerifier : options.verifier;
  const { config } = loadServerConfig({
    TRUSTED_IP_HEADER: TEST_IP_HEADER,
    ...options.env,
  });
  const stores =
    options.stores ??
    memoryStores({
      presenceTtl: config.presence.ttl,
      ...(options.env === undefined ? {} : { env: options.env }),
    });
  const devices = verifier === null ? null : stores.database.devices;
  const streams = new StreamRegistry();
  const api = await startTestApi({
    ...(options.env === undefined ? {} : { env: options.env }),
    verifier,
    rateLimiter: stores.rateLimiter,
    users: stores.database.users,
    checks: devices === null ? [] : [deviceCheck(devices)],
    services: createServices({
      config,
      presence: stores.presence,
      events: stores.events,
      clipboards: stores.clipboards,
      codes: stores.codes,
      indexes: stores.indexes,
      invites: stores.invites,
      items: stores.items,
      uploads: stores.uploads,
      blobs: stores.blobs,
      storage: stores.storage,
      rateLimiter: stores.rateLimiter,
      devices,
      streams,
    }),
  });
  return Object.assign(api, { stores, streams });
}
