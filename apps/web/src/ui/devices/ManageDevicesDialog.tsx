import type { Device } from '@clipboard/proto-gen';
import Dialog from '@mui/material/Dialog';
import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../../i18n';
import { messageOf } from '../../i18n/message';
import { useAction } from '../cards/useAction';
import { deviceName } from '../deviceInfo';
import { AccountDeviceStatus, DeviceCard } from './DeviceCard';

/*
 * Manage in "My devices" (docs/devices.md, "Logging in and out"): the
 * account's other devices, each with Remove, which asks first. Removing
 * one (a lost phone, say) takes it off the account (DeleteDevice); this
 * device stops trusting it at once, whatever the API answers, and the
 * account's other devices once they see the list without it. This device
 * goes by logging out instead. A device that leaves the account while its
 * removal is asked about takes the question with it. Switching between the
 * list and the question moves focus to the heading of what shows.
 */

/** Removing failed: the engine untrusted it first, the API kept it. */
const NOT_REMOVED = messageOf('myDevices.removeFailed');

export interface ManageDevicesDialogProps {
  /** The account's devices other than this one, as "My devices" has them. */
  devices: readonly Device[];
  onClose(): void;
}

export function ManageDevicesDialog({
  devices,
  onClose,
}: ManageDevicesDialogProps) {
  const titleId = useId();
  const textId = useId();
  const remove = useAction();
  /**
   * The device whose removal it asks about, while it does; `n` tells one
   * asking from the next, so an earlier failure doesn't show again.
   */
  const [asking, setAsking] = useState<{ id: string; n: number } | null>(null);
  const asked = useRef(0);
  /** The asking the last removal was for. */
  const [ranFor, setRanFor] = useState(0);
  const device = devices.find((d) => d.id === asking?.id);
  // Gone from the account meanwhile: the question goes, for good.
  if (asking !== null && device === undefined) {
    setAsking(null);
  }
  const error = asking?.n === ranFor ? remove.error : null;
  const ask = (id: string) => setAsking({ id, n: ++asked.current });

  const heading = useRef<HTMLHeadingElement>(null);
  /** What shows: the list, or the question about one device. */
  const view = device?.id ?? null;
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) {
      return;
    }
    shown.current = view;
    heading.current?.focus();
  }, [view]);

  return (
    <Dialog
      open
      onClose={() => {
        if (!remove.busy) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      {device === undefined ? (
        <>
          <h2 className="sec" id={titleId} ref={heading} tabIndex={-1}>
            {t('myDevices.manageTitle')}
          </h2>
          <p className="sub" id={textId} style={{ marginTop: 8 }}>
            {t('myDevices.manageText')}
          </p>
          {devices.length === 0 ? (
            <div className="empty" style={{ marginTop: 14 }}>
              {t('myDevices.none')}
            </div>
          ) : (
            <div className="devices" style={{ marginTop: 14 }}>
              {devices.map((d) => (
                <DeviceCard
                  key={d.id}
                  info={d.info}
                  status={<AccountDeviceStatus device={d} />}
                >
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    aria-label={t('device.removeName', {
                      name: deviceName(d.info),
                    })}
                    onClick={() => ask(d.id)}
                  >
                    {t('action.remove')}
                  </button>
                </DeviceCard>
              ))}
            </div>
          )}
          <div className="overlay-actions">
            <button type="button" className="btn btn-text" onClick={onClose}>
              {t('action.done')}
            </button>
          </div>
        </>
      ) : (
        <>
          <h2 className="sec" id={titleId} ref={heading} tabIndex={-1}>
            {t('myDevices.removeTitle', { name: deviceName(device.info) })}
          </h2>
          <p className="sub" id={textId} style={{ marginTop: 8 }}>
            {t('myDevices.removeText', { name: deviceName(device.info) })}
          </p>
          {error !== null && (
            <p
              className="sub"
              role="alert"
              style={{ marginTop: 8, color: 'var(--warn)' }}
            >
              {error}
            </p>
          )}
          <div className="overlay-actions">
            <button
              type="button"
              className="btn btn-danger"
              disabled={remove.busy}
              onClick={() => {
                if (remove.busy) {
                  return;
                }
                setRanFor(asking?.n ?? 0);
                remove.run(async (engine) => {
                  await engine.removeDevice(device.id);
                  setAsking(null);
                }, NOT_REMOVED);
              }}
            >
              {t('action.remove')}
            </button>
            <button
              type="button"
              className="btn btn-text"
              disabled={remove.busy}
              onClick={() => setAsking(null)}
            >
              {t('action.cancel')}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
