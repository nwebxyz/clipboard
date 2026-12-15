import {
  DeviceInfoSchema,
  DeviceInfo_Client as Client,
  DeviceInfo_Os as Os,
  DeviceInfo_Type as Type,
} from '@clipboard/proto-gen';
import { isMessage } from '@bufbuild/protobuf';
import { describe, expect, test } from 'vitest';
import { parseDeviceInfo } from './deviceInfo.js';

// Real User-Agent strings, as browsers send them today. Chrome, Edge and Firefox freeze the parts that
// used to identify the device (the OS version, the device model), and iOS 26 freezes its OS version.
const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1',
  iphoneFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/145.0 Mobile/15E148 Safari/605.1.15',
  iphoneEdge:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/143.0.3650.96 Version/18.0 Mobile/15E148 Safari/605.1.15',
  // An in-app web view: WebKit, but not Safari (there is no Safari/ token).
  iphoneWebView:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  // iPadOS 13 and later ask for the desktop site by default, so Safari on an iPad sends a Mac UA.
  ipadSafariDesktopSite:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  ipadSafariMobileSite:
    'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  // Chrome on an Android tablet leaves out "Mobile".
  androidTabletChrome:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  androidEdge:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.0.0',
  androidFirefox:
    'Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0',
  androidFirefoxTablet:
    'Mozilla/5.0 (Android 16; Tablet; rv:145.0) Gecko/145.0 Firefox/145.0',
  androidSamsung:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windowsFirefox:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
  windowsOpera:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 OPR/125.0.0.0',
  macFirefox:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  macEdge:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  chromeOs:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  linuxFirefox:
    'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0',
  linuxChrome:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
};

/** What `parseDeviceInfo` says about `userAgent`, as `[type, os, client]` enum names. */
function parse(
  userAgent: string,
  rest: {
    uaPlatform?: string;
    uaMobile?: boolean;
    maxTouchPoints?: number;
  } = {},
) {
  const info = parseDeviceInfo({ userAgent, ...rest }, 'Mango');
  return {
    type: Type[info.type],
    os: Os[info.os],
    client: Client[info.client],
  };
}

describe('parseDeviceInfo: the main devices', () => {
  test.each([
    ['iPhone Safari', UA.iphoneSafari, 'MOBILE', 'IOS', 'SAFARI'],
    ['Android phone Chrome', UA.androidChrome, 'MOBILE', 'ANDROID', 'CHROME'],
    ['Windows Edge', UA.windowsEdge, 'DESKTOP', 'WINDOWS', 'EDGE'],
    ['macOS Firefox', UA.macFirefox, 'DESKTOP', 'MACOS', 'FIREFOX'],
    ['macOS Chrome', UA.macChrome, 'DESKTOP', 'MACOS', 'CHROME'],
    ['macOS Safari', UA.macSafari, 'DESKTOP', 'MACOS', 'SAFARI'],
    ['ChromeOS', UA.chromeOs, 'DESKTOP', 'CHROMEOS', 'CHROME'],
    ['Linux Firefox', UA.linuxFirefox, 'DESKTOP', 'LINUX', 'FIREFOX'],
    ['Linux Chrome', UA.linuxChrome, 'DESKTOP', 'LINUX', 'CHROME'],
    ['Windows Chrome', UA.windowsChrome, 'DESKTOP', 'WINDOWS', 'CHROME'],
    ['Windows Firefox', UA.windowsFirefox, 'DESKTOP', 'WINDOWS', 'FIREFOX'],
    ['Android Firefox', UA.androidFirefox, 'MOBILE', 'ANDROID', 'FIREFOX'],
  ])('%s', (_label, userAgent, type, os, client) => {
    expect(parse(userAgent)).toEqual({ type, os, client });
  });
});

describe('parseDeviceInfo: tablets', () => {
  test('an iPad that asks for the mobile site says so in the UA', () => {
    expect(parse(UA.ipadSafariMobileSite)).toEqual({
      type: 'TABLET',
      os: 'IPADOS',
      client: 'SAFARI',
    });
  });

  test('an iPad that asks for the desktop site looks like a Mac with a touch screen', () => {
    expect(parse(UA.ipadSafariDesktopSite, { maxTouchPoints: 5 })).toEqual({
      type: 'TABLET',
      os: 'IPADOS',
      client: 'SAFARI',
    });
  });

  test('a Mac that reports no touch points is a Mac', () => {
    expect(parse(UA.ipadSafariDesktopSite, { maxTouchPoints: 0 })).toEqual({
      type: 'DESKTOP',
      os: 'MACOS',
      client: 'SAFARI',
    });
    expect(parse(UA.ipadSafariDesktopSite)).toEqual({
      type: 'DESKTOP',
      os: 'MACOS',
      client: 'SAFARI',
    });
  });

  test('one touch point is not an iPad', () => {
    expect(parse(UA.macChrome, { maxTouchPoints: 1 }).os).toBe('MACOS');
  });

  test('an iPad beats macOS for every browser that shares the Mac UA', () => {
    expect(parse(UA.macChrome, { maxTouchPoints: 5 })).toEqual({
      type: 'TABLET',
      os: 'IPADOS',
      client: 'CHROME',
    });
    expect(parse(UA.macFirefox, { maxTouchPoints: 5 })).toEqual({
      type: 'TABLET',
      os: 'IPADOS',
      client: 'FIREFOX',
    });
  });

  test('touch points do not make a Windows or Linux device an iPad', () => {
    expect(parse(UA.windowsEdge, { maxTouchPoints: 10 }).os).toBe('WINDOWS');
    expect(parse(UA.linuxChrome, { maxTouchPoints: 10 }).os).toBe('LINUX');
  });

  test('an Android device whose UA has no "Mobile" is a tablet', () => {
    expect(parse(UA.androidTabletChrome)).toEqual({
      type: 'TABLET',
      os: 'ANDROID',
      client: 'CHROME',
    });
  });

  test('Firefox on an Android tablet is a tablet', () => {
    expect(parse(UA.androidFirefoxTablet)).toEqual({
      type: 'TABLET',
      os: 'ANDROID',
      client: 'FIREFOX',
    });
  });
});

describe('parseDeviceInfo: the client, in order', () => {
  test('Edge beats Chrome on every platform it runs on', () => {
    expect(parse(UA.windowsEdge).client).toBe('EDGE');
    expect(parse(UA.macEdge).client).toBe('EDGE');
    expect(parse(UA.androidEdge).client).toBe('EDGE'); // EdgA/
    expect(parse(UA.iphoneEdge).client).toBe('EDGE'); // EdgiOS/
  });

  test('Chrome on iOS is Chrome, not Safari', () => {
    expect(parse(UA.iphoneChrome)).toEqual({
      type: 'MOBILE',
      os: 'IOS',
      client: 'CHROME',
    });
  });

  test('Firefox on iOS is Firefox, not Safari', () => {
    expect(parse(UA.iphoneFirefox)).toEqual({
      type: 'MOBILE',
      os: 'IOS',
      client: 'FIREFOX',
    });
  });

  test('Chrome beats Safari, since a Chrome UA ends in "Safari/"', () => {
    expect(parse(UA.macChrome).client).toBe('CHROME');
    expect(parse(UA.androidChrome).client).toBe('CHROME');
  });

  test('a browser built on Chromium that is not Chrome is not called Chrome', () => {
    expect(parse(UA.windowsOpera)).toEqual({
      type: 'DESKTOP',
      os: 'WINDOWS',
      client: 'UNKNOWN',
    });
    expect(parse(UA.androidSamsung)).toEqual({
      type: 'MOBILE',
      os: 'ANDROID',
      client: 'UNKNOWN',
    });
  });

  test('a web view that is not Safari has no client', () => {
    expect(parse(UA.iphoneWebView)).toEqual({
      type: 'MOBILE',
      os: 'IOS',
      client: 'UNKNOWN',
    });
  });

  test('a browser never reports the mobile app or a watch', () => {
    for (const userAgent of Object.values(UA)) {
      const info = parseDeviceInfo({ userAgent, maxTouchPoints: 5 }, 'Mango');
      expect(info.client).not.toBe(Client.APP);
      expect(info.type).not.toBe(Type.WATCH);
    }
  });
});

describe('parseDeviceInfo: Client Hints break ties', () => {
  test('a "Mac" with touch points is a real Mac when its hints say macOS', () => {
    // Only Chromium sends hints, and Chromium on an iPad never does, so hints that say macOS mean a Mac.
    expect(
      parse(UA.macChrome, { maxTouchPoints: 5, uaPlatform: 'macOS' }),
    ).toEqual({ type: 'DESKTOP', os: 'MACOS', client: 'CHROME' });
  });

  test('a phone UA with no "Mobile" is a phone when its hints say mobile', () => {
    expect(parse(UA.androidTabletChrome, { uaMobile: true }).type).toBe(
      'MOBILE',
    );
  });

  test('a UA with "Mobile" is a phone whatever the hints say', () => {
    expect(parse(UA.androidChrome, { uaMobile: false }).type).toBe('MOBILE');
  });

  test('a generic Linux UA is Android when its hints say Android', () => {
    // Chrome for Android sends a Linux UA when it asks for the desktop site.
    expect(parse(UA.linuxChrome, { uaPlatform: 'Android' })).toEqual({
      type: 'TABLET',
      os: 'ANDROID',
      client: 'CHROME',
    });
    expect(
      parse(UA.linuxChrome, { uaPlatform: 'Android', uaMobile: true }),
    ).toEqual({ type: 'MOBILE', os: 'ANDROID', client: 'CHROME' });
  });

  test('a generic Linux UA is ChromeOS when its hints say so', () => {
    expect(parse(UA.linuxChrome, { uaPlatform: 'Chrome OS' }).os).toBe(
      'CHROMEOS',
    );
    expect(parse(UA.linuxChrome, { uaPlatform: 'Chromium OS' }).os).toBe(
      'CHROMEOS',
    );
  });

  test('a UA that says nothing about the OS takes it from the hints', () => {
    const userAgent = 'Mozilla/5.0 AppleWebKit/537.36 Chrome/143.0.0.0';
    expect(parse(userAgent, { uaPlatform: 'Windows' })).toEqual({
      type: 'DESKTOP',
      os: 'WINDOWS',
      client: 'CHROME',
    });
    expect(parse(userAgent, { uaPlatform: 'macOS' }).os).toBe('MACOS');
    expect(parse(userAgent, { uaPlatform: 'Linux' }).os).toBe('LINUX');
    expect(parse(userAgent, { uaPlatform: 'Android', uaMobile: true })).toEqual(
      { type: 'MOBILE', os: 'ANDROID', client: 'CHROME' },
    );
  });

  test('the hints can come quoted, as in the Sec-CH-UA-Platform header', () => {
    expect(parse(UA.linuxChrome, { uaPlatform: '"Android"' }).os).toBe(
      'ANDROID',
    );
  });

  test('hints never change an OS the UA states', () => {
    expect(parse(UA.windowsEdge, { uaPlatform: 'Android' }).os).toBe('WINDOWS');
    expect(parse(UA.iphoneSafari, { uaPlatform: 'Windows' }).os).toBe('IOS');
    expect(parse(UA.chromeOs, { uaPlatform: 'Linux' }).os).toBe('CHROMEOS');
    expect(parse(UA.linuxChrome, { uaPlatform: 'Windows' }).os).toBe('LINUX');
  });

  test('a platform the hints do not know changes nothing', () => {
    expect(parse(UA.linuxChrome, { uaPlatform: 'Unknown' }).os).toBe('LINUX');
    expect(parse(UA.linuxChrome, { uaPlatform: '' }).os).toBe('LINUX');
    expect(parse('', { uaPlatform: 'Unknown' }).os).toBe('UNKNOWN');
  });
});

describe('parseDeviceInfo: odd input', () => {
  test('an empty UA gives unknown for the type, OS and client', () => {
    expect(parse('')).toEqual({
      type: 'UNKNOWN',
      os: 'UNKNOWN',
      client: 'UNKNOWN',
    });
  });

  test('a UA that is not a browser gives unknown', () => {
    expect(parse('curl/8.7.1')).toEqual({
      type: 'UNKNOWN',
      os: 'UNKNOWN',
      client: 'UNKNOWN',
    });
  });

  test('an unknown OS with a "Mobile" UA or mobile hints is a mobile device', () => {
    expect(
      parse('Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 Firefox/48.0'),
    ).toEqual({ type: 'MOBILE', os: 'UNKNOWN', client: 'FIREFOX' });
    expect(parse('', { uaMobile: true }).type).toBe('MOBILE');
  });

  test('headless Chrome is Chrome', () => {
    expect(
      parse(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36',
      ).client,
    ).toBe('CHROME');
  });

  test('copies the name through, as it is', () => {
    expect(parseDeviceInfo({ userAgent: UA.macSafari }, 'Sam’s Mac').name).toBe(
      'Sam’s Mac',
    );
    expect(parseDeviceInfo({ userAgent: '' }, '').name).toBe('');
  });

  test('returns a DeviceInfo message', () => {
    const info = parseDeviceInfo({ userAgent: UA.macSafari }, 'Mango');
    expect(isMessage(info, DeviceInfoSchema)).toBe(true);
    expect(info.$typeName).toBe('clipboard.device.v1.DeviceInfo');
  });
});
