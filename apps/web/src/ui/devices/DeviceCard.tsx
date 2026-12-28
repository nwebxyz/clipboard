import { timestampMs } from '@bufbuild/protobuf/wkt';
import { MINUTE } from '@clipboard/config';
import type { Device, DeviceInfo } from '@clipboard/proto-gen';
import { type ReactNode, useEffect, useState } from 'react';
import { t } from '../../i18n';
import { deviceIcon, deviceKind, deviceName } from '../deviceInfo';
import { formatAgo } from '../format';
import { Icon } from '../icons';

/*
 * A device as "On this network" and "My devices" show it (the mockup's
 * `.device`): its icon for its type, its name, OS and browser, its status
 * and its buttons. Never which clipboards it's in.
 */

export interface DeviceCardProps {
  info: DeviceInfo | undefined;
  /** This device: the mockup's dashed card. */
  self?: boolean;
  status: ReactNode;
  /** Its buttons, after the status. */
  children?: ReactNode;
  /** What went wrong with one of its buttons, under them. */
  error?: string | null;
  /** In place of `error`: a notice with a button of its own. */
  notice?: ReactNode;
}

export function DeviceCard({
  info,
  self = false,
  status,
  children,
  error = null,
  notice,
}: DeviceCardProps) {
  return (
    <div className={self ? 'device self' : 'device'}>
      <div className="top">
        <span className="dic">
          <Icon name={deviceIcon(info)} size={22} />
        </span>
        <div>
          {/* This device's name is on its way: a line with nothing in it. */}
          <div className="dn">
            {self && !info?.name ? '\u00a0' : deviceName(info)}
          </div>
          <div className="dm">{deviceKind(info)}</div>
        </div>
      </div>
      <div className="act">
        {status}
        {children}
      </div>
      {notice ? (
        <div role="alert" style={{ marginTop: 12 }}>
          {notice}
        </div>
      ) : (
        error !== null && (
          <div className="dm" role="alert" style={{ color: 'var(--warn)' }}>
            {error}
          </div>
        )
      )}
    </div>
  );
}

/** A device with an open stream. */
export function OnlineStatus() {
  return (
    <span className="status">
      <span className="online" />
      {t('device.online')}
    </span>
  );
}

/** The time now, again every `every` ms. */
function useNow(every: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** One of the account's devices: online, or when it was last seen. */
export function AccountDeviceStatus({ device }: { device: Device }) {
  const now = useNow(MINUTE);
  if (device.online) {
    return <OnlineStatus />;
  }
  const seen = device.lastSeenAt && timestampMs(device.lastSeenAt);
  return (
    <span className="status">
      <span className="offline" />
      {seen === undefined
        ? t('device.offline')
        : t('device.lastSeen', { ago: formatAgo(Math.max(0, now - seen)) })}
    </span>
  );
}
