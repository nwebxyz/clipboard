import {
  type DeviceInfo,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
} from '@clipboard/proto-gen';
import { t } from '../i18n';
import type { IconName } from './icons';

/*
 * A device as the page names it: its OS and browser ("Windows · Edge"), and
 * the mockup's icon for its kind.
 */

const OS: Record<DeviceInfo_Os, string> = {
  [DeviceInfo_Os.UNKNOWN]: '',
  [DeviceInfo_Os.MACOS]: 'macOS',
  [DeviceInfo_Os.WINDOWS]: 'Windows',
  [DeviceInfo_Os.LINUX]: 'Linux',
  [DeviceInfo_Os.CHROMEOS]: 'ChromeOS',
  [DeviceInfo_Os.ANDROID]: 'Android',
  [DeviceInfo_Os.IOS]: 'iOS',
  [DeviceInfo_Os.IPADOS]: 'iPadOS',
};

const CLIENT: Record<DeviceInfo_Client, string> = {
  [DeviceInfo_Client.UNKNOWN]: '',
  /** In words: `clientOf`. */
  [DeviceInfo_Client.APP]: '',
  [DeviceInfo_Client.CHROME]: 'Chrome',
  [DeviceInfo_Client.SAFARI]: 'Safari',
  [DeviceInfo_Client.FIREFOX]: 'Firefox',
  [DeviceInfo_Client.EDGE]: 'Edge',
};

/** What the page calls a device whose name it doesn't have. */
export const unknownDevice = (): string => t('device.unknown');

/** Its name, or "A device" when it has none. */
export function deviceName(info: DeviceInfo | undefined): string {
  return info?.name || unknownDevice();
}

const clientOf = (client: DeviceInfo_Client) =>
  client === DeviceInfo_Client.APP ? t('device.app') : CLIENT[client];

/** Its OS and browser, what's known of them: `Windows · Edge`. */
export function deviceKind(info: DeviceInfo | undefined): string {
  if (info === undefined) {
    return '';
  }
  return [OS[info.os], clientOf(info.client)]
    .filter((part) => part !== undefined && part !== '')
    .join(' · ');
}

/** Its name, OS and browser: `Home PC · Windows · Edge`. */
export function deviceLabel(info: DeviceInfo | undefined): string {
  return [info?.name ?? '', deviceKind(info)]
    .filter((part) => part !== '')
    .join(' · ');
}

/** The mockup's icon: a laptop for a Mac, a desktop for other computers, else a phone. */
export function deviceIcon(info: DeviceInfo | undefined): IconName {
  if (info?.type === DeviceInfo_Type.DESKTOP) {
    return info.os === DeviceInfo_Os.MACOS ? 'laptop' : 'desktop';
  }
  if (info?.type === DeviceInfo_Type.UNKNOWN || info === undefined) {
    return 'desktop';
  }
  return 'phone';
}
