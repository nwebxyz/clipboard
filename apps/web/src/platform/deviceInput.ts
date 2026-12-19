import type { DeviceInfoInput } from '@clipboard/protocol';

/*
 * What this browser says about itself, for this device's type and OS
 * (`parseDeviceInfo` in @clipboard/protocol): the User-Agent Client Hints
 * where the browser has them (Chromium), else the User-Agent alone. Display
 * only: nothing here is trusted.
 */

/** The hints `parseDeviceInfo` reads. */
interface Hints {
  platform?: string;
  mobile?: boolean;
}

/** `navigator.userAgentData`, which only Chromium has (and TypeScript's DOM types lack). */
interface UserAgentData {
  platform: string;
  mobile: boolean;
  getHighEntropyValues?(hints: string[]): Promise<Hints>;
}

/** The parts of `navigator` it reads. */
export interface BrowserNavigator {
  userAgent: string;
  maxTouchPoints: number;
  userAgentData?: UserAgentData;
}

/**
 * The browser's own description of the device. The hints come from
 * `getHighEntropyValues` when it answers, else from what `userAgentData`
 * has without asking; a browser with neither gives its User-Agent and touch
 * points only. Never rejects.
 */
export async function readDeviceInput(
  nav: BrowserNavigator,
): Promise<DeviceInfoInput> {
  const input: DeviceInfoInput = {
    userAgent: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints,
  };
  const data = nav.userAgentData;
  if (data === undefined) {
    return input;
  }
  let hints: Hints = { platform: data.platform, mobile: data.mobile };
  try {
    const asked = await data.getHighEntropyValues?.(['platform', 'mobile']);
    if (asked !== undefined) {
      hints = { ...hints, ...asked };
    }
  } catch {
    // Refused: what it has without asking.
  }
  if (hints.platform !== undefined) {
    input.uaPlatform = hints.platform;
  }
  if (hints.mobile !== undefined) {
    input.uaMobile = hints.mobile;
  }
  return input;
}
