import {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_NAME_MIN_LENGTH,
} from '@clipboard/config';
import Dialog from '@mui/material/Dialog';
import { useId, useState } from 'react';
import { t } from '../../i18n';
import { messageOf } from '../../i18n/message';
import { useAction } from '../cards/useAction';
import { errorProps } from '../start/SendDialog';

/*
 * Rename (docs/devices.md, "Renaming"): this device, or one of the account's
 * devices. The engine saves it through the API: UpdateDevice for a
 * registered device, else this device's presence. A name has 1 to 64
 * characters (the config's bounds), counted as characters, not UTF-16 units.
 */

const TOO_LONG = messageOf('device.nameLength', {
  min: DEVICE_NAME_MIN_LENGTH,
  max: DEVICE_NAME_MAX_LENGTH,
});

/** Rename, and its pop-up, for the device `deviceId` called `name`. */
export function RenameButton({
  deviceId,
  name,
}: {
  deviceId: string;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn btn-text btn-sm"
        aria-label={t('device.renameName', { name })}
        onClick={() => setOpen(true)}
      >
        {t('action.rename')}
      </button>
      {open && (
        <RenameDialog
          deviceId={deviceId}
          name={name}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export interface RenameDialogProps {
  deviceId: string;
  /** Its name now: the field starts with it. */
  name: string;
  onClose(): void;
}

export function RenameDialog({ deviceId, name, onClose }: RenameDialogProps) {
  const titleId = useId();
  const errorId = useId();
  const [value, setValue] = useState(name);
  const save = useAction();
  const next = value.trim();
  const length = [...next].length;
  const tooLong = length > DEVICE_NAME_MAX_LENGTH;
  const valid = length >= DEVICE_NAME_MIN_LENGTH && !tooLong;
  const error = tooLong ? TOO_LONG.say() : save.error;

  function submit() {
    if (!valid || save.busy) {
      return;
    }
    if (next === name) {
      return onClose();
    }
    save.run(
      async (engine) => {
        await engine.renameDevice(deviceId, next);
        onClose();
      },
      messageOf('failed.rename', { name }),
    );
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!save.busy) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="sec" id={titleId}>
          {t('device.renameName', { name })}
        </h2>
        <div className="link" style={{ marginTop: 14 }}>
          <div className="url">
            <input
              aria-label={t('device.nameLabel')}
              {...errorProps(error === null ? undefined : errorId)}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onFocus={(e) => e.target.select()}
              className="field-input"
            />
          </div>
        </div>
        {error !== null && (
          <p
            id={errorId}
            className="sub"
            role="alert"
            style={{ marginTop: 8, color: 'var(--warn)' }}
          >
            {error}
          </p>
        )}
        <div className="overlay-actions">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={save.busy || !valid}
          >
            {t('action.save')}
          </button>
          <button
            type="button"
            className="btn btn-text"
            disabled={save.busy}
            onClick={onClose}
          >
            {t('action.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
