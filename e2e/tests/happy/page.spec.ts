import { expect } from '@playwright/test';
import { test } from '../../src/fixtures';
import { DEMO_LABEL } from '../../src/messages';

/*
 * The page runs against the real API, not the in-tab demo: two tabs on the
 * same machine see each other under "On this network", which only the API's
 * presence can tell them.
 */

test('the page runs against the real API', async ({ people }) => {
  const [a, b] = await people(2);

  await expect(
    a.page.getByRole('heading', { name: /Online clipboard/ }),
  ).toBeVisible();
  await expect(a.page.getByText(DEMO_LABEL)).toHaveCount(0);

  await expect(
    a.page.getByRole('button', {
      name: `Invite ${await b.deviceName()}`,
      exact: true,
    }),
  ).toBeVisible();
});
