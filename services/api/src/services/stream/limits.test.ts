import { GiB } from '@clipboard/config';
import { loadServerConfig } from '@clipboard/config/server';
import { describe, expect, test } from 'vitest';
import type { PublicCaller } from '../../auth/caller';
import { limitsFor } from './limits';

const anonymous: PublicCaller = {
  tier: 'anonymous',
  clientIp: '203.0.113.7',
  ipGroup: '203.0.113.7',
  device: { id: 'd1' },
};
const free: PublicCaller = { ...anonymous, user: { id: 'u1' }, tier: 'free' };

describe('limitsFor', () => {
  test('anonymous defaults', () => {
    const { config } = loadServerConfig({});
    const limits = limitsFor(config, anonymous);
    expect(limits.maxItemSize).toBe(BigInt(10 * GiB));
    expect(limits.maxClipboards).toBe(1);
    expect(limits.clipboardMaxDevices).toBeUndefined();
    expect(limits.clipboardMaxItems).toBe(100);
    expect(limits.clipboardMaxUploadedItems).toBe(300);
    expect(limits.createDisabled).toBe(false);
    expect(limits.presenceTtl).toMatchObject({ seconds: 60n, nanos: 0 });
  });

  test('ANONYMOUS_CREATE_DISABLED is set for anonymous callers only', () => {
    const { config } = loadServerConfig({ ANONYMOUS_CREATE_DISABLED: 'true' });
    expect(limitsFor(config, anonymous).createDisabled).toBe(true);
    expect(limitsFor(config, free).createDisabled).toBe(false);
  });

  test("the caller's tier limits", () => {
    const { config } = loadServerConfig({
      LIMIT_FREE_MAX_CLIPBOARDS: '10',
      LIMIT_FREE_CLIPBOARD_MAX_DEVICES: '5',
    });
    const limits = limitsFor(config, free);
    expect(limits.maxClipboards).toBe(10);
    expect(limits.clipboardMaxDevices).toBe(5);
  });
});
