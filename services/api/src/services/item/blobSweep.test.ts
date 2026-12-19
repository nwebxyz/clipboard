import { loadServerConfig } from '@clipboard/config/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { againEntry } from '../../stores/blobExpiry';
import { blobKey } from '../../stores/storage';
import { memoryStores } from '../../testing/harness';
import { newId } from '../clipboard/rules';
import { BlobSweep } from './blobSweep';

/*
 * The blob sweep on fake time (Date only: the sweep's own timer is real).
 */

const T0 = Date.UTC(2026, 11, 1);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp(env: Record<string, string> = {}) {
  const { config } = loadServerConfig(env);
  const stores = memoryStores({ presenceTtl: config.presence.ttl });
  const deps = { ...stores, config };
  return { stores, deps, sweep: new BlobSweep(deps) };
}

type SetUp = ReturnType<typeof setUp>;

/** A blob in storage, due at `dueAt`, or unknown to the index. */
async function blob({ stores }: SetUp, dueAt?: number): Promise<string> {
  const key = blobKey(newId(), newId());
  const expiresAt = Date.now() + 24 * HOUR;
  await stores.storage.startUpload(key, { size: 10, partSize: 10, expiresAt });
  if (dueAt !== undefined) {
    await stores.blobs.set([key], dueAt);
  }
  return key;
}

/** Every key in the index, due or not. */
const indexed = ({ stores }: SetUp) => stores.blobs.due(T0 + 1000 * HOUR, 5000);

test('deletes the blobs that are due, and their entries with them', async () => {
  const s = setUp();
  await blob(s, T0 + MINUTE);
  const later = await blob(s, T0 + MINUTE + 1);
  expect(await s.sweep.pass()).toBe(0);
  vi.setSystemTime(T0 + MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  expect(s.stores.storage.keys()).toEqual([later]);
  expect(await indexed(s)).toEqual([later]);
});

test('goes on past one batch', async () => {
  const s = setUp();
  for (let i = 0; i < 250; i++) {
    await blob(s, T0);
  }
  expect(await s.sweep.pass()).toBe(250);
  expect(s.stores.storage.keys()).toEqual([]);
});

test('a blob storage won’t delete is tried again one interval later, and the rest still go', async () => {
  const s = setUp({ BLOB_SWEEP_INTERVAL: '2m' });
  const stuck = await blob(s, T0 - 1);
  await blob(s, T0);
  const { storage } = s.stores;
  const remove = storage.remove.bind(storage);
  const failing = vi
    .spyOn(storage, 'remove')
    .mockImplementation(async (key) => {
      if (key === stuck) {
        throw new Error('no');
      }
      await remove(key);
    });
  expect(await s.sweep.pass()).toBe(1);
  expect(storage.keys()).toEqual([stuck]);

  failing.mockRestore();
  vi.setSystemTime(T0 + 2 * MINUTE - 1);
  expect(await s.sweep.pass()).toBe(0);
  vi.setSystemTime(T0 + 2 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  expect(await indexed(s)).toEqual([]);
});

test('with storage down a pass stops after one batch, and nothing is forgotten', async () => {
  const s = setUp();
  for (let i = 0; i < 150; i++) {
    await blob(s, T0);
  }
  s.stores.storage.down(true);
  const remove = vi.spyOn(s.stores.storage, 'remove');
  expect(await s.sweep.pass()).toBe(0);
  expect(remove).toHaveBeenCalledTimes(100);
  expect(await indexed(s)).toHaveLength(150);
});

test('an entry moved to a later time while its blob was being deleted stays', async () => {
  const s = setUp();
  const key = await blob(s, T0);
  const { storage, blobs } = s.stores;
  const remove = storage.remove.bind(storage);
  vi.spyOn(storage, 'remove').mockImplementation(async (k) => {
    await remove(k);
    // As when its upload is cancelled meanwhile: a part may still land.
    await blobs.set([k], T0 + 15 * MINUTE);
  });
  await s.sweep.pass();
  expect(await indexed(s)).toEqual([key]);
});

test('the listing finds blobs the index lost, once they’re older than any clipboard’s', async () => {
  const s = setUp({ CLIPBOARD_MAX_LIFETIME: '1h', ITEM_STORAGE_GRACE: '20m' });
  await blob(s);
  vi.setSystemTime(T0 + 1);
  const younger = await blob(s);
  vi.setSystemTime(T0 + HOUR + 20 * MINUTE + 1);
  expect(await s.sweep.list()).toBe(1);
  expect(await s.sweep.pass()).toBe(1);
  expect(s.stores.storage.keys()).toEqual([younger]);
});

test('the listing leaves a blob to the deadline it has', async () => {
  // Its clipboard opened before the operator made the lifetime shorter.
  const s = setUp({ CLIPBOARD_MAX_LIFETIME: '1h', ITEM_STORAGE_GRACE: '20m' });
  const key = await blob(s, T0 + 24 * HOUR);
  vi.setSystemTime(T0 + 2 * HOUR);
  await s.sweep.list();
  expect(await s.sweep.pass()).toBe(0);
  expect(s.stores.storage.keys()).toEqual([key]);
});

test('deletes a blob that was uploading once more, for a part that came late', async () => {
  const s = setUp();
  const key = await blob(s, T0);
  await s.stores.blobs.set([againEntry(key)], T0 + 15 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  expect(await indexed(s)).toEqual([againEntry(key)]);
  const expiresAt = T0 + 24 * HOUR;
  await s.stores.storage.startUpload(key, { size: 1, partSize: 1, expiresAt });
  vi.setSystemTime(T0 + 15 * MINUTE);
  expect(await s.sweep.pass()).toBe(1);
  expect(s.stores.storage.keys()).toEqual([]);
  expect(await indexed(s)).toEqual([]);
});

test('one instance lists per BLOB_LIST_INTERVAL', async () => {
  const s = setUp({ BLOB_LIST_INTERVAL: '30m' });
  const other = new BlobSweep(s.deps);
  await blob(s);
  vi.setSystemTime(T0 + 48 * HOUR);
  expect(await s.sweep.list()).toBe(1);
  expect(await other.list()).toBe(0);
  vi.setSystemTime(T0 + 48 * HOUR + 30 * MINUTE);
  expect(await other.list()).toBe(1);
});

test('started, it lists and sweeps every interval until stopped', async () => {
  const s = setUp({ BLOB_SWEEP_INTERVAL: '1s' });
  await blob(s);
  await blob(s, T0);
  vi.setSystemTime(T0 + 48 * HOUR);
  s.sweep.start();
  await vi.waitFor(() => expect(s.stores.storage.keys()).toEqual([]), {
    timeout: 3000,
  });
  await s.sweep.stop();
  expect(await indexed(s)).toEqual([]);
});
