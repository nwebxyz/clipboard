import { expect, test } from '@playwright/test';
import { DEMO_LABEL } from '../../src/messages';

/*
 * The page runs against the real API, not the in-tab demo: two tabs on the
 * same machine see each other under "On this network", which only the API's
 * presence can tell them.
 */

test('the page runs against the real API', async ({ browser }) => {
  const [a, b] = await Promise.all([
    browser.newContext(),
    browser.newContext(),
  ]);
  const [pageA, pageB] = await Promise.all([a.newPage(), b.newPage()]);
  await Promise.all([pageA.goto('/'), pageB.goto('/')]);

  await expect(
    pageA.getByRole('heading', { name: /Online clipboard/ }),
  ).toBeVisible();
  await expect(pageA.getByText(DEMO_LABEL)).toHaveCount(0);

  const nameOfB = await pageB.locator('.device.self .dn').innerText();
  await expect(
    pageA.getByRole('button', { name: `Invite ${nameOfB}` }),
  ).toBeVisible();

  await Promise.all([a.close(), b.close()]);
});
