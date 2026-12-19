import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { loadServerConfig } from '@clipboard/config/server';
import { Clipboard_CloseReason, Clipboard_State } from '@clipboard/proto-gen';
import { generateCode } from '@clipboard/protocol';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { topics } from '../../stores/events';
import { clipboardRecord } from '../../testing/clipboardFixtures';
import { memoryStores } from '../../testing/harness';
import { ClipboardDomain } from './domain';
import { newId } from './rules';
import { CloseSweep } from './sweep';

/*
 * The close sweep on fake time (Date only: the sweep's own timer is real).
 */

const T0 = Date.UTC(2026, 11, 1);
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp() {
  const { config } = loadServerConfig({});
  const stores = memoryStores({ presenceTtl: config.presence.ttl });
  const domain = new ClipboardDomain({ ...stores, config });
  return { stores, domain, sweep: new CloseSweep(domain, 10) };
}

/** A clipboard as CreateClipboard would leave it, on u1's account. */
async function seed(
  { stores }: ReturnType<typeof setUp>,
  times: { idleMs: number; maxMs: number },
) {
  const record = clipboardRecord({
    id: newId(),
    now: Date.now(),
    code: generateCode(),
    ...times,
  });
  record.onAccount = true;
  record.ownerUserId = 'u1';
  await stores.codes.claim(record.code, record.id, Date.now() + 100 * MINUTE);
  await stores.indexes.addToAccount(
    'u1',
    record.id,
    Date.now() + times.maxMs,
    null,
  );
  await stores.clipboards.create(record);
  return record;
}

test('closes a clipboard at its idle close time, not before, and tidies after it', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  const heard = vi.fn();
  await s.stores.events.subscribe([topics.clipboardUser('u1')], heard);

  vi.setSystemTime(T0 + 10 * MINUTE - 1);
  expect(await s.sweep.pass()).toBe(0);
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);

  const stored = await s.stores.clipboards.get(record.id);
  expect(stored?.record.state).toBe(Clipboard_State.CLOSED);
  expect(stored?.record.closeReason).toBe(Clipboard_CloseReason.IDLE);
  expect((await s.stores.codes.get(record.code))?.clipboardId).toBeUndefined();
  expect(await s.stores.indexes.account('u1')).toEqual([]);
  await vi.waitFor(() =>
    expect(heard).toHaveBeenCalledWith(topics.clipboardUser('u1'), record.id),
  );
  // Done once: the next pass finds nothing.
  expect(await s.sweep.pass()).toBe(0);
});

test('at the maximum lifetime the reason is MAX_LIFETIME', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 10 * MINUTE });
  vi.setSystemTime(T0 + 10 * MINUTE);
  await s.sweep.pass();
  expect((await s.stores.clipboards.get(record.id))?.record.closeReason).toBe(
    Clipboard_CloseReason.MAX_LIFETIME,
  );
});

test('a clipboard extended since is left open', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  await s.stores.clipboards.update(record.id, (c) => {
    c.record.idleExpiresAt = timestampFromMs(T0 + 20 * MINUTE);
  });
  vi.setSystemTime(T0 + 10 * MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  expect((await s.stores.clipboards.get(record.id))?.record.state).toBe(
    Clipboard_State.OPEN,
  );
});

test('a record that expired leaves the index', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  vi.setSystemTime(T0 + 20 * MINUTE);
  expect(await s.sweep.pass()).toBe(0);
  expect(await s.stores.clipboards.due(Date.now(), 10)).not.toContain(
    record.id,
  );
});

test('started, it sweeps every interval until stopped', async () => {
  const s = setUp();
  const record = await seed(s, { idleMs: 10 * MINUTE, maxMs: 60 * MINUTE });
  vi.setSystemTime(T0 + 10 * MINUTE);
  s.sweep.start();
  await vi.waitFor(async () =>
    expect((await s.stores.clipboards.get(record.id))?.record.state).toBe(
      Clipboard_State.CLOSED,
    ),
  );
  await s.sweep.stop();
});
