import { create } from '@bufbuild/protobuf';
import {
  DeviceInfoSchema,
  PublicDeviceService,
  PublicStreamService,
} from '@clipboard/proto-gen';
import { afterEach, expect, test } from 'vitest';
import type { Database } from '../db/database';
import { memoryDatabase } from '../db/memory';
import { callHeaders, newDevice } from '../testing/callers';
import { createFrom, openTab } from '../testing/clipboardCalls';
import { addItem, addReady, joinAs, KEY } from '../testing/itemCalls';
import {
  memoryStores,
  startServicesApi,
  type ServicesApi,
} from '../testing/harness';

/*
 * Anonymous calls never touch the database (root CLAUDE.md rule 11): every
 * call on this one is recorded, and refused.
 */

let api: ServicesApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

function untouchable(calls: string[]): Database {
  const real = memoryDatabase();
  const refuse = <T extends object>(name: string, store: T): T =>
    new Proxy(store, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') {
          return value;
        }
        return () => {
          calls.push(`${name}.${String(prop)}`);
          throw new Error('an anonymous call touched the database');
        };
      },
    });
  return {
    users: refuse('users', real.users),
    devices: refuse('devices', real.devices),
    close: real.close,
  };
}

test('anonymous Subscribe and UpdatePresence never touch the database', async () => {
  const calls: string[] = [];
  api = await startServicesApi({
    stores: { ...memoryStores(), database: untouchable(calls) },
  });
  const device = await newDevice();
  const info = create(DeviceInfoSchema, { name: 'Mango' });

  const abort = new AbortController();
  const stream = api
    .client(PublicStreamService, callHeaders(device))
    .subscribe({ info }, { signal: abort.signal })
    [Symbol.asyncIterator]();
  for (let i = 0; i < 3; i++) {
    await stream.next();
  }
  await api
    .client(PublicDeviceService, callHeaders(device))
    .updatePresence({ info: create(DeviceInfoSchema, { name: 'Kiwi' }) });
  abort.abort();
  await api.streams.drain(5000);

  expect(calls).toEqual([]);
});

test('anonymous clipboard calls never touch the database', async () => {
  const calls: string[] = [];
  api = await startServicesApi({
    stores: { ...memoryStores(), database: untouchable(calls) },
  });
  const owner = await openTab(api, await newDevice());
  const created = await createFrom(owner);
  const own = { id: created.id, streamId: owner.id };
  await owner.calls().extendClipboard(own);
  await owner.calls().createClipboardCode(own);
  await owner.calls().closeClipboard(own);
  await owner
    .calls()
    .leaveClipboards({ streamId: owner.id, clipboardIds: [created.id] });
  await owner.close();
  await api.streams.drain(5000);

  expect(calls).toEqual([]);
});

test('anonymous item calls never touch the database', async () => {
  const calls: string[] = [];
  api = await startServicesApi({
    stores: { ...memoryStores(), database: untouchable(calls) },
  });
  const owner = await openTab(api, await newDevice());
  const member = await openTab(api, await newDevice());
  const { id: clipboardId } = await createFrom(owner);
  const memberId = await joinAs(api, clipboardId, member);
  const on = (itemId: string) => ({ itemId, streamId: owner.id });

  const ready = await addReady(api, owner, clipboardId);
  const keys = [{ itemId: ready, wrappedKey: KEY }];
  await owner
    .items()
    .addItemKeys({ clipboardId, streamId: owner.id, memberId, keys });
  await member.items().getDownloadUrl({ itemId: ready, streamId: member.id });
  await member
    .items()
    .endDownload({ itemId: ready, streamId: member.id, completed: true });
  await owner.items().deleteItem(on(ready));
  const uploading = (await addItem(owner, clipboardId)).item!.id;
  await owner
    .items()
    .getUploadUrls({ ...on(uploading), firstPart: 1, count: 1 });
  await owner
    .items()
    .updateUploadProgress({ ...on(uploading), uploadedSize: 1n });
  await owner.items().cancelItem(on(uploading));
  await owner.close();
  await member.close();
  await api.streams.drain(5000);

  expect(calls).toEqual([]);
});
