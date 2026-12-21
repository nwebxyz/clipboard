import { expect } from '@playwright/test';
import { KiB, makeFile, MiB, newMarker, sha256Of } from '../../src/files';
import { test } from '../../src/fixtures';

/* Who sees what, and the ways in. */

test('joining by link works like typing the code', async ({ people }) => {
  const [owner, joiner] = await people(2);
  const file = await makeFile('linked.bin', MiB);

  const code = await owner.startWithFiles([file]);
  await owner.waitUploaded([file]);
  await joiner.joinByLink(code);
  expect(await owner.requestCheckCode()).toBe(await joiner.waitingCheckCode());
  await owner.approve();

  expect(await sha256Of(await joiner.download(file.name))).toBe(file.sha256);
});

test('what a member sends back reaches the owner only', async ({ people }) => {
  const [owner, sender, other] = await people(3);
  const shared = await makeFile('for-everyone.bin', 200 * KiB);
  const reply = await makeFile('reply.bin', 400 * KiB);

  const code = await owner.startWithFiles([shared]);
  await owner.waitUploaded([shared]);
  for (const member of [sender, other]) {
    await member.joinByCode(code);
    await member.waitingCheckCode();
    await owner.approve();
    await expect(member.itemRow(shared.name)).toHaveCount(1);
  }

  await sender.sendBack([reply]);
  await sender.waitUploaded([reply]);

  expect(await sha256Of(await owner.download(reply.name))).toBe(reply.sha256);
  await expect(other.itemRow(reply.name)).toHaveCount(0);
});

test('text and secret items', async ({ people }) => {
  const [owner, member] = await people(2);
  const file = await makeFile('cover.bin', 50 * KiB);
  // Its own each run: the system clipboard outlives a test.
  const text = `Meet at gate 12 ${newMarker().slice(-8)}`;
  const secret = 'correct-horse-battery-staple';

  const code = await owner.startWithFiles([file]);
  await member.joinByCode(code);
  await member.waitingCheckCode();
  await owner.approve();
  await owner.sendText(text);
  await owner.sendSecret(secret);

  await expect(member.itemRow(`"${text}"`)).toHaveCount(1);
  expect(await member.copy(`"${text}"`)).toBe(text);
  await expect(member.itemRow('Secret')).toHaveCount(1);
  await expect(member.page.getByText(secret)).toHaveCount(0);
  expect(await member.reveal('Secret')).toBe(secret);
});

test('a removed member loses access', async ({ people }) => {
  const [owner, removed, kept] = await people(3);
  const file = await makeFile('roster.bin', 300 * KiB);

  const code = await owner.startWithFiles([file]);
  await owner.waitUploaded([file]);
  for (const member of [removed, kept]) {
    await member.joinByCode(code);
    await member.waitingCheckCode();
    await owner.approve();
    await expect(member.itemRow(file.name)).toHaveCount(1);
  }

  await owner.removeMember(await removed.deviceName());

  await expect(
    removed.page.getByRole('button', { name: 'Download' }),
  ).toHaveCount(0);
  expect(await sha256Of(await kept.download(file.name))).toBe(file.sha256);
});

test('several files at once become one item each', async ({ people }) => {
  const [owner, member] = await people(2);
  const files = [
    await makeFile('one.bin', 100 * KiB),
    await makeFile('two.bin', 700 * KiB),
    await makeFile('three.bin', 2 * MiB),
  ];

  const code = await owner.startWithFiles(files);
  await owner.waitAllUploaded(files.length);
  await member.joinByCode(code);
  await member.waitingCheckCode();
  await owner.approve();

  await expect(member.items()).toHaveCount(files.length);
  for (const file of files) {
    expect(await sha256Of(await member.download(file.name))).toBe(file.sha256);
  }
});
