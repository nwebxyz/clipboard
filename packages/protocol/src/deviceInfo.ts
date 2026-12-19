import { create } from '@bufbuild/protobuf';
import {
  type DeviceInfo,
  DeviceInfoSchema,
  DeviceInfo_Client as Client,
  DeviceInfo_Os as Os,
  DeviceInfo_Type as Type,
} from '@clipboard/proto-gen';

/**
 * What a browser tells us about itself. Only `userAgent` is needed; the rest are tie-breakers for
 * where the User-Agent string is ambiguous, and each is left out when the browser doesn't have it.
 */
export interface DeviceInfoInput {
  /** `navigator.userAgent`, or the `User-Agent` header. */
  userAgent: string;
  /**
   * The platform from User-Agent Client Hints (`navigator.userAgentData.platform`, or the
   * `Sec-CH-UA-Platform` header, with or without its quotes): `macOS`, `Windows`, `Linux`,
   * `Android`, `Chrome OS`, `iOS` or `Unknown`. Only Chromium sends it.
   */
  uaPlatform?: string;
  /** From User-Agent Client Hints (`navigator.userAgentData.mobile`, or the `Sec-CH-UA-Mobile` header). */
  uaMobile?: boolean;
  /** `navigator.maxTouchPoints`. */
  maxTouchPoints?: number;
}

/**
 * The type, OS and client a browser shows, with `name` as the device's name, as a `DeviceInfo`.
 * Self-declared and for display only, so a best guess is fine and nothing here is trusted.
 *
 * It uses no UA library, only a few ordered checks, because a UA string lists several browsers and
 * several OSes at once. Order is what makes them right:
 *
 * - Client: Edge (`Edg/`, `EdgA/`, `EdgiOS/`) comes before Chrome, since an Edge UA contains
 *   `Chrome/`. Chrome (`Chrome/`, and `CriOS/` on iOS) comes before Safari, since a Chrome UA ends
 *   in `Safari/`. Firefox (`Firefox/`, and `FxiOS/` on iOS) comes before Safari for the same
 *   reason. So `CriOS` is Chrome and `FxiOS` is Firefox even on iOS, which only has WebKit.
 * - OS: iPad comes before iPhone and macOS, since iPadOS asks for the desktop site by default and
 *   so sends a Mac UA: a Macintosh with more than one touch point is an iPad. iPhone and iPad UAs
 *   say `like Mac OS X`, so they come before macOS. Android UAs say `Linux`, so Android comes
 *   before Linux.
 *
 * A browser never reports the mobile app (`APP`, which is the app's own report) or a watch.
 * Anything that can't be told is `UNKNOWN`, so an empty UA gives unknown for all three.
 */
export function parseDeviceInfo(
  input: DeviceInfoInput,
  name: string,
): DeviceInfo {
  const ua = input.userAgent;
  const platform = normalizePlatform(input.uaPlatform);
  const os = detectOs(ua, platform, input.maxTouchPoints ?? 0);
  const mobile = /\bMobile\b/.test(ua) || input.uaMobile === true;
  return create(DeviceInfoSchema, {
    name,
    type: typeFor(os, mobile),
    os,
    client: detectClient(ua),
  });
}

/** A Client Hints platform without quotes or case: `"Chrome OS"` becomes `chrome os`. */
function normalizePlatform(platform: string | undefined): string {
  return (platform ?? '').replaceAll('"', '').trim().toLowerCase();
}

function detectClient(ua: string): Client {
  if (/(?:Edg|EdgA|EdgiOS|Edge)\//.test(ua)) {
    return Client.EDGE;
  }
  // Built on Chromium, and a Chrome UA with one more token, but not Chrome. There's no client for them.
  if (/(?:OPR|OPT|SamsungBrowser|YaBrowser|UCBrowser|Vivaldi)\//.test(ua)) {
    return Client.UNKNOWN;
  }
  if (/(?:Chrome|Chromium|CriOS)\//.test(ua)) {
    return Client.CHROME;
  }
  if (/(?:Firefox|FxiOS)\//.test(ua)) {
    return Client.FIREFOX;
  }
  // An in-app web view on iOS has no `Safari/`, so it isn't Safari.
  if (/Safari\//.test(ua)) {
    return Client.SAFARI;
  }
  return Client.UNKNOWN;
}

function detectOs(ua: string, platform: string, touchPoints: number): Os {
  const fromUa = osFromUserAgent(ua, platform, touchPoints);
  // A bare Linux UA says little: Android and ChromeOS can send one too. Only then do the hints say
  // more than the UA. A UA with no OS at all takes it from the hints. Any other OS the UA states stays.
  if (fromUa === Os.LINUX) {
    const fromHints = osFromPlatform(platform);
    return fromHints === Os.ANDROID || fromHints === Os.CHROMEOS
      ? fromHints
      : Os.LINUX;
  }
  return fromUa === Os.UNKNOWN ? osFromPlatform(platform) : fromUa;
}

function osFromUserAgent(
  ua: string,
  platform: string,
  touchPoints: number,
): Os {
  if (/\biPad\b/.test(ua)) {
    return Os.IPADOS;
  }
  // iPadOS 13 and later send the Mac UA, but a Mac has no touch screen. Hints that say macOS can
  // only come from a Mac, since Safari and every browser on iOS send none.
  if (/\bMacintosh\b/.test(ua) && touchPoints > 1 && platform !== 'macos') {
    return Os.IPADOS;
  }
  if (/\b(?:iPhone|iPod)\b/.test(ua)) {
    return Os.IOS;
  }
  if (/\bAndroid\b/.test(ua)) {
    return Os.ANDROID;
  }
  if (/\bCrOS\b/.test(ua)) {
    return Os.CHROMEOS;
  }
  if (/\bWindows\b/.test(ua)) {
    return Os.WINDOWS;
  }
  if (/\b(?:Macintosh|Mac OS X)\b/.test(ua)) {
    return Os.MACOS;
  }
  if (/\b(?:Linux|X11)\b/.test(ua)) {
    return Os.LINUX;
  }
  return Os.UNKNOWN;
}

/** The OS for a normalised Client Hints platform. Hints can't tell an iPad from an iPhone. */
function osFromPlatform(platform: string): Os {
  switch (platform) {
    case 'macos':
      return Os.MACOS;
    case 'windows':
      return Os.WINDOWS;
    case 'linux':
      return Os.LINUX;
    case 'android':
      return Os.ANDROID;
    case 'chrome os':
    case 'chromium os':
      return Os.CHROMEOS;
    case 'ios':
      return Os.IOS;
    default:
      return Os.UNKNOWN;
  }
}

/**
 * Phones and tablets share an OS on Android: a UA without `Mobile` is a tablet (the token is how
 * Chrome and Firefox tell them apart), unless the hints say it is a phone anyway.
 */
function typeFor(os: Os, mobile: boolean): Type {
  switch (os) {
    case Os.IPADOS:
      return Type.TABLET;
    case Os.IOS:
      return Type.MOBILE;
    case Os.ANDROID:
      return mobile ? Type.MOBILE : Type.TABLET;
    case Os.MACOS:
    case Os.WINDOWS:
    case Os.LINUX:
    case Os.CHROMEOS:
      return Type.DESKTOP;
    default:
      return mobile ? Type.MOBILE : Type.UNKNOWN;
  }
}
