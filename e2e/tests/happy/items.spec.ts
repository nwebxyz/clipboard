import { expect } from '@playwright/test';
import { readSmokeEnv } from '../../src/env';
import { KiB, makeFile, MiB, newMarker } from '../../src/files';
import { test } from '../../src/fixtures';
import {
  expectNoPlaintext,
  openStorage,
  waitForNoBlobs,
} from '../../src/storage';

/*
 * What happens to items, in every view and in storage. Storage is read
 * directly (the disk folder or the bucket) and only under the test's own
 * clipboard: earlier tests' clipboards may still be open.
 */

const storage = openStorage(readSmokeEnv());

test('storage holds only ciphertext', async ({ people }) => {
  const [owner] = await people(1);
  const file = await makeFile('plans.bin', MiB);
  const text = newMarker();

  await owner.startWithFiles([file]);
  await owner.sendText(text);
  await owner.waitAllUploaded(2);

  const clipboard = await owner.clipboardId();
  await expectNoPlaintext(storage, clipboard, [file.marker, text], 2);
});

test('a deleted file disappears from every view', async ({ people }) => {
  const [owner, first, second] = await people(3);
  const kept = await makeFile('kept.bin', 300 * KiB);
  const deleted = await makeFile('deleted.bin', 300 * KiB);

  const code = await owner.startWithFiles([kept, deleted]);
  await owner.waitUploaded([kept, deleted]);
  for (const member of [first, second]) {
    await member.joinByCode(code);
    await member.waitingCheckCode();
    await owner.approve();
    await expect(member.items()).toHaveCount(2);
  }
  const clipboard = await owner.clipboardId();
  await expect.poll(() => storage.blobs(clipboard)).toHaveLength(2);

  await owner.deleteItem(deleted.name);

  for (const person of [owner, first, second]) {
    await expect(person.itemRow(deleted.name)).toHaveCount(0);
    await expect(person.itemRow(kept.name)).toHaveCount(1);
  }
  await expect.poll(() => storage.blobs(clipboard)).toHaveLength(1);
});

test('closing the clipboard stops downloads and deletes the blobs', async ({
  people,
}) => {
  const [owner, member] = await people(2);
  const file = await makeFile('shared.bin', 500 * KiB);

  const code = await owner.startWithFiles([file]);
  await owner.waitUploaded([file]);
  await member.joinByCode(code);
  await member.waitingCheckCode();
  await owner.approve();
  const download = member
    .itemRow(file.name)
    .getByRole('button', { name: 'Download' });
  await expect(download).toBeVisible();
  const clipboard = await owner.clipboardId();
  await expect(member.card(clipboard)).toHaveCount(1);
  await expect.poll(() => storage.blobs(clipboard)).toHaveLength(1);

  await owner.closeClipboard();

  // A closed clipboard's card goes from every tab (docs/clipboards.md, "When
  // a clipboard closes"), and its downloads with it.
  await expect(member.card(clipboard)).toHaveCount(0);
  await expect(owner.card(clipboard)).toHaveCount(0);
  await expect(download).toHaveCount(0);
  await waitForNoBlobs(storage, clipboard);
});
