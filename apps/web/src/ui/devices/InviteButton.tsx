import {
  AccessError_Reason,
  Clipboard_State,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  type NearbyDevice,
} from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import { ConnectError } from '@connectrpc/connect';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useId, useMemo, useState } from 'react';
import { accessReasonOf } from '../../client/access';
import type { ClipboardState, EngineState } from '../../client/types';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { type Message, messageOf } from '../../i18n/message';
import type { Action } from '../cards/useAction';
import { deviceName } from '../deviceInfo';
import { useOneClipboard } from '../dialogs/OneClipboardProvider';
import { useEngine, useEngineState } from '../EngineContext';
import {
  clipboardLimitMessage,
  CREATE_DISABLED_MESSAGE,
  failureMessage,
  FULL_MESSAGE,
} from '../messages';

/*
 * Invite on a device of "On this network" (docs/joining.md, "Inviting a
 * device on this network"). Anonymous, it invites the device to the
 * clipboard this tab owns, or starts a new one with it; which, it decides
 * once the starts on their way are in, so a second quick Invite goes to the
 * clipboard the first one started. Signed in (or owning several), it opens
 * a menu of the clipboards this tab owns plus "+ New clipboard". The menu
 * lists every one of them, whoever is in it, so it never shows which
 * clipboards the device is in. A new clipboard goes through the
 * one-clipboard pop-up like any start. With anonymous creation off, the
 * card says so with Log in (NearbyDevices.tsx).
 */

const ownsOpen = (c: ClipboardState) =>
  c.role === 'owner' && c.clipboard.state === Clipboard_State.OPEN;

function clipboardReasonOf(err: unknown): ClipboardError_Reason | undefined {
  if (!(err instanceof ConnectError)) {
    return undefined;
  }
  return err.findDetails(ClipboardErrorSchema)[0]?.reason;
}

/**
 * Why an invite failed, in words (docs/joining.md, "Errors the client acts
 * on"). A device no longer on this network says nothing: the engine takes
 * it off the list.
 */
function inviteFailure(err: unknown, s: EngineState): Message | null {
  if (accessReasonOf(err) === AccessError_Reason.LOGIN_REQUIRED) {
    return CREATE_DISABLED_MESSAGE;
  }
  switch (clipboardReasonOf(err)) {
    case ClipboardError_Reason.NOT_ON_NETWORK:
      return null;
    case ClipboardError_Reason.CLIPBOARD_LIMIT:
      return clipboardLimitMessage(s);
    case ClipboardError_Reason.FULL:
      return FULL_MESSAGE;
    default:
      return failureMessage(err, messageOf('failed.invite'));
  }
}

export function InviteButton({
  device,
  action,
}: {
  device: NearbyDevice;
  /** The card's: one invite at a time, and what went wrong shows on it. */
  action: Action;
}) {
  const engine = useEngine();
  const withRoom = useOneClipboard();
  const user = useEngineState((s) => s.user);
  const clipboards = useEngineState((s) => s.clipboards);
  const owned = useMemo(() => clipboards.filter(ownsOpen), [clipboards]);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const labelId = useId();
  const name = deviceName(device.info);
  const withMenu = user !== null || owned.length > 1;
  const open = anchor !== null;
  const close = () => setAnchor(null);

  const explain = (err: unknown) => inviteFailure(err, engine.getState());

  /** Invites it to clipboard `to`, or to a new one: the menu's choice. */
  const invite = (to: string | 'new') =>
    action.run(
      (engine) =>
        to === 'new'
          ? withRoom(() => engine.invite(device.id, 'new'))
          : engine.invite(device.id, to),
      explain,
    );

  /**
   * Anonymous, with no menu: to the clipboard this tab owns, else a new
   * one. Chosen once the starts and joins on their way have settled.
   */
  const inviteHere = () =>
    action.run((engine) => {
      const ownedNow = () =>
        engine.getState().clipboards.find(ownsOpen)?.clipboard.id;
      return withRoom(() => engine.invite(device.id, ownedNow() ?? 'new'), {
        needed: () => ownedNow() === undefined,
      });
    }, explain);

  return (
    <>
      <button
        type="button"
        className="btn btn-outline btn-sm invite"
        aria-label={t('device.inviteName', { name })}
        disabled={action.busy}
        {...(withMenu && {
          'aria-haspopup': 'menu' as const,
          'aria-expanded': open,
          'aria-controls': open ? menuId : undefined,
        })}
        onClick={(e) => {
          if (withMenu) {
            setAnchor(e.currentTarget);
          } else {
            inviteHere();
          }
        }}
      >
        {t('action.invite')}
      </button>
      {withMenu && (
        <Menu
          id={menuId}
          anchorEl={anchor}
          open={open}
          onClose={close}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          slotProps={{ list: { 'aria-labelledby': labelId } }}
        >
          <li className="label" id={labelId} role="presentation">
            {t('device.inviteNameTo', { name })}
          </li>
          {owned.map((c) => (
            <MenuItem
              key={c.clipboard.id}
              onClick={() => {
                close();
                invite(c.clipboard.id);
              }}
            >
              {/* One flex item, so the space stays. */}
              <span>
                <Rich
                  text="card.clipboardCode"
                  names={{
                    code: (
                      <span className="sid">
                        {formatCode(c.clipboard.code)}
                      </span>
                    ),
                  }}
                />
              </span>
            </MenuItem>
          ))}
          <MenuItem
            onClick={() => {
              close();
              invite('new');
            }}
          >
            {t('action.newClipboard')}
          </MenuItem>
        </Menu>
      )}
    </>
  );
}
