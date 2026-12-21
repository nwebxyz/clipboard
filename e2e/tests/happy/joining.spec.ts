import { expect } from '@playwright/test';
import { KiB, makeFile, MiB, sha256Of } from '../../src/files';
import { test } from '../../src/fixtures';

/*
 * Starting a clipboard and letting people in, as anonymous users. Every
 * download is checked byte for byte against what was sent.
 */

test('starts a clipboard with files', async ({ people }) => {
  const [owner] = await people(1);
  const files = [
    await makeFile('notes.bin', 100 * KiB),
    await makeFile('photo.bin', MiB),
  ];

  const code = await owner.startWithFiles(files);

  expect(code).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);
  await owner.waitUploaded(files);
});

test('a joiner the owner approves gets what is there and what comes next', async ({
  people,
}) => {
  const [owner, joiner] = await people(2);
  const first = await makeFile('first.bin', MiB);
  const second = await makeFile('second.bin', 300 * KiB);

  const code = await owner.startWithFiles([first]);
  await joiner.joinByCode(code);
  const shownToJoiner = await joiner.waitingCheckCode();
  expect(await owner.requestCheckCode()).toBe(shownToJoiner);
  await owner.approve();
  await owner.addFiles([second]);

  for (const file of [first, second]) {
    expect(await sha256Of(await joiner.download(file.name))).toBe(file.sha256);
  }
});

test('a joiner the owner rejects gets nothing', async ({ people }) => {
  const [owner, joiner] = await people(2);
  const file = await makeFile('private.bin', 200 * KiB);

  const code = await owner.startWithFiles([file]);
  await owner.waitUploaded([file]);
  await joiner.joinByCode(code);
  await joiner.waitingCheckCode();
  await owner.reject();

  await expect(joiner.page.getByText(/ rejected your request$/)).toBeVisible();
  await expect(joiner.items()).toHaveCount(0);
  await expect(owner.memberRows()).toHaveCount(0);
});

test('someone joining after the upload sees the files', async ({ people }) => {
  const [owner, joiner] = await people(2);
  const files = [
    await makeFile('report.bin', 2 * MiB),
    await makeFile('slides.bin', 500 * KiB),
  ];

  const code = await owner.startWithFiles(files);
  await owner.waitUploaded(files);
  await joiner.joinByCode(code);
  await joiner.waitingCheckCode();
  await owner.approve();

  await expect(joiner.items()).toHaveCount(files.length);
  for (const file of files) {
    expect(await sha256Of(await joiner.download(file.name))).toBe(file.sha256);
  }
});
