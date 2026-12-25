import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Item_State } from '@clipboard/proto-gen';
import { expect, test } from 'vitest';
import { endedRecord } from '../../stores/items';
import { itemRecord } from '../../testing/itemFixtures';
import { endedView, itemView } from './views';

/* docs/items.md, "Who sees what". */

const NOW = Date.UTC(2026, 11, 1);
const OWNER = { memberId: undefined };
const [M1, M2] = [{ memberId: 'm1' }, { memberId: 'm2' }];

const owners = () => itemRecord({ id: 'a', clipboardId: 'c', now: NOW });
const members = () =>
  itemRecord({ id: 'b', clipboardId: 'c', now: NOW, memberId: 'm1' });

test('the owner sees its own item with its readers and no key', () => {
  const record = owners();
  record.readers[0]!.downloadedAt = timestampFromMs(NOW + 5);
  record.readers[0]!.downloadingSince = timestampFromMs(NOW + 3);
  const view = itemView(record, OWNER)!;
  expect(view.memberId).toBeUndefined();
  expect(view.wrappedKey).toBeUndefined();
  expect(view.encryptedHeader).toEqual(record.encryptedHeader);
  expect(view.readers).toHaveLength(1);
  expect(view.readers[0]).toMatchObject({
    memberId: 'm1',
    downloadedAt: timestampFromMs(NOW + 5),
    downloadingSince: timestampFromMs(NOW + 3),
  });
});

test('a member sees the owner’s item only with a key, and never who reads it', () => {
  const record = owners();
  const view = itemView(record, M1)!;
  expect(view.wrappedKey).toEqual(record.readers[0]!.wrappedKey);
  expect(view.readers).toEqual([]);
  expect(itemView(record, M2)).toBeUndefined();
});

test('a member’s item is seen by that member, without a key and with the owner as its reader, and by the owner, with one', () => {
  const record = members();
  record.readers[0]!.downloadedAt = timestampFromMs(NOW + 5);
  const own = itemView(record, M1)!;
  expect(own.memberId).toBe('m1');
  expect(own.wrappedKey).toBeUndefined();
  expect(own.readers).toHaveLength(1);
  expect(own.readers[0]).toMatchObject({
    memberId: '',
    downloadedAt: timestampFromMs(NOW + 5),
  });
  const view = itemView(record, OWNER)!;
  expect(view.wrappedKey).toEqual(record.readers[0]!.wrappedKey);
  expect(view.readers).toEqual([]);
  expect(itemView(record, M2)).toBeUndefined();
});

test('the final state has no header, key or readers', () => {
  const ended = endedRecord(owners(), Item_State.DELETED, NOW + 9);
  const view = endedView(ended);
  expect(view.state).toBe(Item_State.DELETED);
  expect(view.endedAt).toEqual(timestampFromMs(NOW + 9));
  expect(view.encryptedHeader).toHaveLength(0);
  expect(view.wrappedKey).toBeUndefined();
  expect(view.readers).toEqual([]);
});

test('no view has what only the API needs', () => {
  const view = itemView(owners(), OWNER)!;
  for (const field of ['streamId', 'publicIp', 'storageKey', 'uploadId']) {
    expect(view).not.toHaveProperty(field);
  }
});
