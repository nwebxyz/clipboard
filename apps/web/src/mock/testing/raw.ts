import {
  ConnectError,
  createClient,
  createRouterTransport,
} from '@connectrpc/connect';
import {
  deviceIdFromSecret,
  generateClipboardKeyPair,
  generateDeviceSecret,
  toBase64Url,
} from '@clipboard/crypto';
import {
  AuthDeviceService,
  type Clipboard,
  Clipboard_KeyAlgorithm,
  type Event,
  PublicClipboardService,
  PublicDeviceService,
  PublicItemService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { expect, vi } from 'vitest';
import { createTestClock } from '../../client/testing/clock';
import { DEVICE_SECRET_HEADER, IP_HEADER } from '../server/callers';
import { createMockServer, type MockServerOptions } from '../server/index';

/*
 * For the mock server's own tests: a server, and tabs that talk to it with
 * raw ConnectRPC clients, no engine in between.
 */

/** The ConnectError `p` rejects with. Fails when it resolves. */
export async function rejection(p: Promise<unknown>): Promise<ConnectError> {
  try {
    await p;
  } catch (err) {
    return ConnectError.from(err);
  }
  throw new Error('expected a rejection');
}

export type RawDevice = ReturnType<ReturnType<typeof setup>['device']>;
export type RawTab = Awaited<ReturnType<RawDevice['tab']>>;

export function setup(opts: Partial<MockServerOptions> = {}) {
  const clock = createTestClock();
  const server = createMockServer({ ...opts, clock });

  /** A device; with `token`, logged in as that token's user. */
  function device(
    secret: Uint8Array | null = generateDeviceSecret(),
    ip = '192.0.2.1',
    token?: string,
  ) {
    const transport = createRouterTransport(server.register, {
      transport: {
        interceptors: [
          (next) => (req) => {
            if (secret) {
              req.header.set(DEVICE_SECRET_HEADER, toBase64Url(secret));
            }
            req.header.set(IP_HEADER, ip);
            if (token) {
              req.header.set('authorization', `Bearer ${token}`);
            }
            return next(req);
          },
        ],
      },
    });
    const clipboards = createClient(PublicClipboardService, transport);
    const devices = createClient(PublicDeviceService, transport);
    const streams = createClient(PublicStreamService, transport);
    const items = createClient(PublicItemService, transport);
    const auth = createClient(AuthDeviceService, transport);

    /** Opens a stream, as a device named `name`, and keeps its events. */
    async function tab(
      previousStreamId?: string,
      clipboardIds: string[] = [],
      name = 'Desk',
    ) {
      const abort = new AbortController();
      const events: Event[] = [];
      const done = (async () => {
        for await (const e of streams.subscribe(
          { previousStreamId, clipboardIds, info: { name } },
          { signal: abort.signal },
        )) {
          events.push(e);
        }
      })().catch(() => undefined);
      await vi.waitFor(() => expect(events[0]?.event.case).toBe('connected'));
      const first = events[0]?.event;
      const streamId = first?.case === 'connected' ? first.value.streamId : '';
      const clipboardEvents = () =>
        events.flatMap((e) =>
          e.event.case === 'clipboard' ? [e.event.value] : [],
        );
      const itemEvents = () =>
        events.flatMap((e) => (e.event.case === 'item' ? [e.event.value] : []));
      return { streamId, events, clipboardEvents, itemEvents, abort, done };
    }

    async function start(streamId: string): Promise<Clipboard> {
      const { publicKey } = await generateClipboardKeyPair();
      return clipboards.createClipboard({
        streamId,
        ownerPublicKey: publicKey,
        ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      });
    }

    const deviceId = () =>
      secret ? deviceIdFromSecret(secret) : Promise.resolve('');

    return { clipboards, devices, streams, items, auth, tab, start, deviceId };
  }

  return { clock, server, device };
}
