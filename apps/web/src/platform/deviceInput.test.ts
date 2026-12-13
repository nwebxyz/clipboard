import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
} from '@clipboard/proto-gen';
import { parseDeviceInfo } from '@clipboard/protocol';
import { describe, expect, test, vi } from 'vitest';
import { readDeviceInput } from './deviceInput.js';

/*
 * What the browser says about itself, for this device's type and OS: the
 * User-Agent Client Hints where it has them, else the User-Agent alone.
 */

/** An Android tablet asking for the desktop site sends a Linux desktop UA. */
const DESKTOP_LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
/** iPadOS sends a Mac UA, and no hints. */
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

describe('readDeviceInput', () => {
  test('with client hints: the platform and mobile flag from getHighEntropyValues', async () => {
    const getHighEntropyValues = vi.fn(async () => ({
      platform: 'Android',
      mobile: false,
    }));
    const input = await readDeviceInput({
      userAgent: DESKTOP_LINUX_UA,
      maxTouchPoints: 5,
      userAgentData: { platform: 'Linux', mobile: true, getHighEntropyValues },
    });
    expect(getHighEntropyValues).toHaveBeenCalledTimes(1);
    expect(input).toEqual({
      userAgent: DESKTOP_LINUX_UA,
      maxTouchPoints: 5,
      uaPlatform: 'Android',
      uaMobile: false,
    });
    expect(parseDeviceInfo(input, 'Mango')).toMatchObject({
      type: DeviceInfo_Type.TABLET,
      os: DeviceInfo_Os.ANDROID,
      client: DeviceInfo_Client.CHROME,
    });
  });

  test('when getHighEntropyValues fails: the hints it has without asking', async () => {
    const input = await readDeviceInput({
      userAgent: DESKTOP_LINUX_UA,
      maxTouchPoints: 0,
      userAgentData: {
        platform: 'Chrome OS',
        mobile: false,
        getHighEntropyValues: () => Promise.reject(new Error('Refused.')),
      },
    });
    expect(input).toMatchObject({ uaPlatform: 'Chrome OS', uaMobile: false });
    expect(parseDeviceInfo(input, 'Mango').os).toBe(DeviceInfo_Os.CHROMEOS);
  });

  test('without getHighEntropyValues: the hints it has', async () => {
    const input = await readDeviceInput({
      userAgent: DESKTOP_LINUX_UA,
      maxTouchPoints: 0,
      userAgentData: { platform: 'Linux', mobile: false },
    });
    expect(input).toMatchObject({ uaPlatform: 'Linux', uaMobile: false });
  });

  test('without client hints (Safari, Firefox): the User-Agent and touch points alone', async () => {
    const input = await readDeviceInput({
      userAgent: MAC_UA,
      maxTouchPoints: 5,
    });
    expect(input).toEqual({ userAgent: MAC_UA, maxTouchPoints: 5 });
    expect(parseDeviceInfo(input, 'Mango')).toMatchObject({
      type: DeviceInfo_Type.TABLET,
      os: DeviceInfo_Os.IPADOS,
      client: DeviceInfo_Client.SAFARI,
    });
  });
});
