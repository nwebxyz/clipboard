import { create, type MessageInitShape } from '@bufbuild/protobuf';
import {
  AccessErrorSchema,
  type Clipboard,
  Clipboard_KeyAlgorithm,
  ClipboardErrorSchema,
  DeviceInfoSchema,
  type Event,
  type Item,
  ItemErrorSchema,
  PublicClipboardService,
  PublicItemService,
  PublicStreamService,
  type SubscribeRequestSchema,
} from '@clipboard/proto-gen';
import { type Client, ConnectError } from '@connectrpc/connect';
import { callHeaders, type TestDevice } from './callers';
import type { TestApi } from './harness';

/*
 * Clipboard calls for tests through a test API: a tab (a stream whose events
 * are collected as they come) and the clipboard calls it makes.
 */

export const OWNER_KEY = new Uint8Array(32).fill(9);

export interface TabOptions {
  user?: string;
  ip?: string;
  request?: MessageInitShape<typeof SubscribeRequestSchema>;
}

export interface TestTab {
  readonly id: string;
  readonly device: TestDevice;
  /** Every event so far, in order. */
  readonly events: Event[];
  /** The clipboard events so far. */
  clipboards(): Clipboard[];
  /** Waits for a clipboard event that matches, from those so far or to come. */
  clipboard(match: (c: Clipboard) => boolean, ms?: number): Promise<Clipboard>;
  /** The item events so far. */
  itemViews(): Item[];
  /** Waits for an item event that matches, likewise. */
  item(match: (i: Item) => boolean, ms?: number): Promise<Item>;
  /** Whether the stream has ended. */
  ended(): boolean;
  /** The clipboard client, as this tab's device and login. */
  calls(): Client<typeof PublicClipboardService>;
  /** The item client, likewise. */
  items(): Client<typeof PublicItemService>;
  close(): Promise<void>;
}

/** Opens a stream from `device` and collects its events until closed. */
export async function openTab(
  api: TestApi,
  device: TestDevice,
  options: TabOptions = {},
): Promise<TestTab> {
  const headers = callHeaders(device, {
    ...(options.user === undefined ? {} : { user: options.user }),
    ...(options.ip === undefined ? {} : { ip: options.ip }),
  });
  const abort = new AbortController();
  const events: Event[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const iterable = api
    .client(PublicStreamService, headers)
    .subscribe(
      { info: create(DeviceInfoSchema, { name: 'Mango' }), ...options.request },
      { signal: abort.signal },
    );
  const pump = (async () => {
    try {
      for await (const event of iterable) {
        events.push(event);
        wake?.();
      }
    } catch {
      // Closed by the test, or refused: `ended` says so.
    } finally {
      ended = true;
      wake?.();
    }
  })();

  async function waitFor<T>(find: () => T | undefined, ms = 3000): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = find();
      if (found !== undefined) {
        return found;
      }
      if (ended) {
        throw new Error('the stream ended');
      }
      if (Date.now() > deadline) {
        throw new Error('timed out waiting for an event');
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 20);
      });
    }
  }

  const clipboards = () =>
    events.flatMap((e) =>
      e.event.case === 'clipboard' ? [e.event.value] : [],
    );
  const itemViews = () =>
    events.flatMap((e) => (e.event.case === 'item' ? [e.event.value] : []));
  const id = await waitFor(() =>
    events[0]?.event.case === 'connected'
      ? events[0].event.value.streamId
      : undefined,
  );
  // Connected, Limits and the first presence event have arrived.
  await waitFor(() => (events.length >= 3 ? true : undefined));
  return {
    id,
    device,
    events,
    clipboards,
    clipboard: (match, ms) => waitFor(() => clipboards().find(match), ms),
    itemViews,
    item: (match, ms) => waitFor(() => itemViews().find(match), ms),
    ended: () => ended,
    calls: () => api.client(PublicClipboardService, headers),
    items: () => api.client(PublicItemService, headers),
    async close() {
      abort.abort();
      await pump;
    },
  };
}

/** Starts a clipboard from `tab`. */
export function createFrom(tab: TestTab): Promise<Clipboard> {
  return tab.calls().createClipboard({
    streamId: tab.id,
    ownerPublicKey: OWNER_KEY,
    ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
  });
}

/** How a call was refused: its code and typed reasons, or undefined codes when it wasn't. */
export async function refusal(call: Promise<unknown>) {
  const err = await call.then(
    () => undefined,
    (e: unknown) => ConnectError.from(e),
  );
  return {
    code: err?.code,
    reason: err?.findDetails(ClipboardErrorSchema)[0]?.reason,
    access: err?.findDetails(AccessErrorSchema)[0]?.reason,
    item: err?.findDetails(ItemErrorSchema)[0]?.reason,
    missingParts: err?.findDetails(ItemErrorSchema)[0]?.missingParts,
  };
}
