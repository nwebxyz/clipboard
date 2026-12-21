import { expect } from '@playwright/test';
import { readSmokeEnv } from '../../src/env';
import { KiB, makeFile, sha256Of } from '../../src/files';
import { test } from '../../src/fixtures';
import { CLIPBOARD_CLOSED, ownerLeft } from '../../src/messages';

/* How a clipboard lives and ends. */

const idleSeconds = readSmokeEnv().config.clipboards.idleTtl / 1000;

test("members can still download after the owner's tab closes", async ({
  people,
}) => {
  const [owner, member] = await people(2);
  const file = await makeFile('keepsake.bin', 400 * KiB);

  const code = await owner.startWithFiles([file]);
  await owner.waitUploaded([file]);
  await member.joinByCode(code);
  await member.waitingCheckCode();
  await owner.approve();
  await expect(member.itemRow(file.name)).toHaveCount(1);
  const ownerName = await owner.deviceName();

  await owner.closeTab();

  await expect(member.page.getByText(ownerLeft(ownerName))).toBeVisible();
  expect(await sha256Of(await member.download(file.name))).toBe(file.sha256);
});

test('a closed code says so', async ({ people }) => {
  const [owner, latecomer] = await people(2);
  const file = await makeFile('gone.bin', 10 * KiB);

  const code = await owner.startWithFiles([file]);
  await owner.closeClipboard();
  await expect(owner.ownerCard()).toHaveCount(0);
  await latecomer.joinByCode(code);

  await expect(latecomer.page.getByText(CLIPBOARD_CLOSED)).toBeVisible();
});

test('Extend resets the countdown to the full idle time', async ({
  people,
}) => {
  test.slow();
  const [owner, member] = await people(2);
  const file = await makeFile('timer.bin', 10 * KiB);

  const code = await owner.startWithFiles([file]);
  await member.joinByCode(code);
  await member.waitingCheckCode();
  await owner.approve();
  await expect(member.itemRow(file.name)).toHaveCount(1);
  await expect
    .poll(() => owner.countdownSeconds(), { timeout: 30_000 })
    .toBeLessThanOrEqual(idleSeconds - 8);

  await owner.extend();

  for (const person of [owner, member]) {
    await expect
      .poll(() => person.countdownSeconds(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(idleSeconds - 3);
  }
});
