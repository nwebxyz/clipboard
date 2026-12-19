import { create } from '@bufbuild/protobuf';
import { PRESENCE_TTL } from '@clipboard/config';
import { generateOwnerNonce, keyCommitment } from '@clipboard/crypto';
import {
  Clipboard_CloseReason,
  Clipboard_KeyAlgorithm,
  Clipboard_State,
  Clipboard_Viewer,
  DeviceInfoSchema,
  type Event,
  Item_State,
  Member_Status,
  MemberState,
  PublicStreamService,
} from '@clipboard/proto-gen';
import type { RedisClientType } from 'redis';
import { afterAll, expect, test } from 'vitest';
import { redisCodeStore } from '../../clipboards/codes';
import { redisClipboardIndexStore } from '../../clipboards/indexes';
import { redisOpenInviteStore } from '../../clipboards/invites';
import { redisClipboardStore } from '../../clipboards/redis';
import { memoryDatabase } from '../../db/memory';
import { redisEventBus } from '../../events/redis';
import { redisBlobExpiryStore } from '../../items/expiry';
import { redisItemStore } from '../../items/redis';
import { redisOpenUploadStore } from '../../items/uploads';
import { redisPresenceStore } from '../../presence/redis';
import { connectRedis } from '../../redis';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { createFrom, openTab } from '../../testing/clipboardCalls';
import {
  memoryStores,
  startServicesApi,
  type ServicesApi,
} from '../../testing/harness';
import { TEST_REDIS_URL, uniqueName } from '../../testing/integration';
import { addReady, KEY } from '../../testing/itemCalls';
import { memoryBlobStorage } from '../../stores/storage';

/*
 * Two API instances on one Redis, as behind a load balancer: presence,
 * clipboards and their events cross between them.
 */

const clients: RedisClientType[] = [];
const apis: ServicesApi[] = [];
afterAll(async () => {
  for (const api of apis) {
    await api.close();
  }
  for (const api of apis) {
    await api.streams.drain(5000);
  }
  await Promise.all(clients.map((c) => c.close()));
});

const presencePrefix = uniqueName('presence');
const eventPrefix = uniqueName('ev');
const clipboardPrefix = uniqueName('clip');
const itemPrefix = uniqueName('item');
const blobPrefix = uniqueName('blob');
/** One bucket for every instance. */
const storage = memoryBlobStorage();

async function instance(): Promise<ServicesApi> {
  const redis = await connectRedis(TEST_REDIS_URL);
  const subscriber = await connectRedis(TEST_REDIS_URL);
  clients.push(redis, subscriber);
  const api = await startServicesApi({
    stores: {
      ...memoryStores(),
      presence: redisPresenceStore(redis, { prefix: presencePrefix }),
      events: redisEventBus(redis, subscriber, eventPrefix),
      database: memoryDatabase(),
      clipboards: redisClipboardStore(redis, {
        graceMs: PRESENCE_TTL,
        prefix: clipboardPrefix,
      }),
      codes: redisCodeStore(redis, { prefix: clipboardPrefix }),
      indexes: redisClipboardIndexStore(redis, { prefix: clipboardPrefix }),
      invites: redisOpenInviteStore(redis, { prefix: clipboardPrefix }),
      items: redisItemStore(redis, {
        endedMs: PRESENCE_TTL,
        prefix: itemPrefix,
      }),
      uploads: redisOpenUploadStore(redis, { prefix: itemPrefix }),
      blobs: redisBlobExpiryStore(redis, { prefix: blobPrefix }),
      storage,
    },
  });
  apis.push(api);
  return api;
}

function subscribe(api: ServicesApi, device: TestDevice) {
  const abort = new AbortController();
  const events = api
    .client(PublicStreamService, callHeaders(device))
    .subscribe(
      { info: create(DeviceInfoSchema, { name: 'Mango' }) },
      { signal: abort.signal },
    )
    [Symbol.asyncIterator]();
  return {
    /** The device IDs of the next presence event, skipping anything else. */
    async nearby(): Promise<string[]> {
      for (;;) {
        const { value, done } = await events.next();
        if (done) {
          throw new Error('the stream ended');
        }
        const event: Event = value;
        if (event.event.case === 'presence') {
          return event.event.value.nearby.map((d) => d.id);
        }
      }
    },
    close: () => abort.abort(),
  };
}

test("two instances see each other's devices, and a closed stream drops out", async () => {
  const [one, two] = [await instance(), await instance()];
  const [a, b] = [await newDevice(), await newDevice()];

  const onOne = subscribe(one, a);
  expect(await onOne.nearby()).toEqual([]);
  const onTwo = subscribe(two, b);
  expect(await onTwo.nearby()).toEqual([a.id]);
  expect(await onOne.nearby()).toEqual([b.id]);

  onTwo.close();
  expect(await onOne.nearby()).toEqual([]);
  onOne.close();
}, 10_000);

test('a clipboard started on one instance reaches the account’s tabs on the other', async () => {
  const [one, two] = [await instance(), await instance()];
  const owner = await openTab(one, await newDevice(), { user: 'u1' });
  const watcher = await openTab(two, await newDevice(), { user: 'u1' });
  try {
    const created = await createFrom(owner);
    const seen = await watcher.clipboard((c) => c.id === created.id);
    expect(seen.viewer).toBe(Clipboard_Viewer.NONE);
    expect(seen.ownerState).toBe(MemberState.ACTIVE);

    // Closed from the watcher's instance, on the account.
    await watcher
      .calls()
      .closeClipboard({ id: created.id, streamId: watcher.id });
    expect(
      await owner.clipboard((c) => c.state === Clipboard_State.CLOSED),
    ).toMatchObject({ closeReason: Clipboard_CloseReason.FROM_ACCOUNT });
  } finally {
    await owner.close();
    await watcher.close();
  }
}, 10_000);

test('a device joins through a code on the other instance: each side sees its own view', async () => {
  const [one, two] = [await instance(), await instance()];
  const owner = await openTab(one, await newDevice());
  const member = await openTab(two, await newDevice());
  try {
    const created = await createFrom(owner);
    const key = new Uint8Array(32).fill(5);
    const found = await member
      .calls()
      .lookupClipboard({ code: created.code, streamId: member.id });
    expect(found.ownerState).toBe(MemberState.ACTIVE);
    const asked = await member.calls().requestJoin({
      clipboardId: created.id,
      streamId: member.id,
      keyCommitment: await keyCommitment(created.id, key),
      keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      code: created.code,
    });
    const memberId = asked.members[0]!.id;
    const ids = { clipboardId: created.id, memberId };
    await owner.clipboard((c) => c.members.length === 1);
    await owner.calls().answerJoin({
      ...ids,
      streamId: owner.id,
      ownerNonce: generateOwnerNonce(),
    });
    await member.clipboard((c) => c.members[0]?.ownerNonce.length === 32);
    await member
      .calls()
      .revealJoin({ ...ids, streamId: member.id, publicKey: key });
    await owner.clipboard((c) => c.members[0]?.publicKey.length === 32);
    await owner.calls().acceptJoin({ ...ids, streamId: owner.id });

    const joined = await member.clipboard(
      (c) => c.members[0]?.status === Member_Status.JOINED,
    );
    expect(joined.viewer).toBe(Clipboard_Viewer.MEMBER);
    expect(joined.members[0]!.publicIp).toBeUndefined();
    const ownerView = await owner.clipboard(
      (c) => c.members[0]?.status === Member_Status.JOINED,
    );
    expect(ownerView.members[0]!.publicIp).toBeDefined();
    expect(ownerView.members[0]!.publicKey).toEqual(key);

    // An item sent on one instance reaches the tab on the other, with its key;
    // deleted, so does its final state.
    const itemId = await addReady(one, owner, created.id, {
      keys: [{ memberId, wrappedKey: KEY }],
    });
    const got = await member.item((i) => i.state === Item_State.READY);
    expect(got).toMatchObject({ id: itemId, wrappedKey: KEY });
    await owner.items().deleteItem({ itemId, streamId: owner.id });
    const ended = await member.item((i) => i.state === Item_State.DELETED);
    expect(ended.id).toBe(itemId);
    expect(ended.wrappedKey).toBeUndefined();

    // And what the member sends back goes the other way.
    const reply = await addReady(two, member, created.id, {
      keys: [{ wrappedKey: KEY }],
    });
    const back = await owner.item(
      (i) => i.id === reply && i.state === Item_State.READY,
    );
    expect(back).toMatchObject({ memberId, wrappedKey: KEY });
  } finally {
    await owner.close();
    await member.close();
  }
}, 10_000);
