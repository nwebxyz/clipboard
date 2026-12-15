import { expect, test } from 'vitest';
import * as config from './index';

/*
 * The main entry is what the web app and the mobile app bundle: it must not
 * pull in the API's env schema (and with it zod). The API imports that from
 * '@clipboard/config/server'.
 */
test('the main entry has no server env schema', () => {
  expect('loadServerConfig' in config).toBe(false);
  expect('ConfigError' in config).toBe(false);
});
