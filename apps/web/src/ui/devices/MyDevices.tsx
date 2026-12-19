import { useMemo, useState } from 'react';
import { deviceName } from '../deviceInfo';
import { useLogIn } from '../dialogs/LoginDialog';
import { useEngineState } from '../EngineContext';
import { Icon } from '../icons';
import { AccountDeviceStatus, DeviceCard } from './DeviceCard';
import { ManageDevicesDialog, NO_OTHER_DEVICES } from './ManageDevicesDialog';
import { RenameButton } from './RenameDialog';

/*
 * "My devices" (apps/web/CLAUDE.md; docs/devices.md): the account's devices
 * other than this one (which is under "On this network"), each with its
 * status and Rename, and Manage to remove one. No Add: they join the
 * account's clipboards on their own. Logged out, a "Log in" prompt instead,
 * which logs in in a pop-up window, never a redirect. Hidden entirely when
 * login is off.
 */

/** The mockup's login card icon box: its own inline style, outside `.device`. */
const LOGIN_ICON = {
  width: 44,
  height: 44,
  borderRadius: 14,
  background: '#fff',
  color: 'var(--deep)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  boxShadow: 'inset 0 0 0 1px var(--line)',
} as const;

const NOTE = { marginTop: 12, color: 'var(--warn)' };

function LoginCard() {
  const logIn = useLogIn();
  return (
    <div className="login-card">
      <span className="dic" style={LOGIN_ICON}>
        <Icon name="laptop" size={22} />
      </span>
      <div className="txt">
        <b>See all your devices here</b>
        <span>
          Log in to send to your phone, laptop or work computer from anywhere.
        </span>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          // Opened inside the click, so the browser allows the pop-up. One
          // the person gives up on leaves the page as it was.
          logIn().catch(() => {});
        }}
      >
        Log in
      </button>
    </div>
  );
}

/** Why the page can't show this device on the account, if it can't. */
function AccountNote() {
  const user = useEngineState((s) => s.user);
  const unregistered = useEngineState((s) => s.unregistered);
  const notRemoved = useEngineState((s) => s.notRemoved);
  let text: string | null = null;
  if (user === null && notRemoved !== null) {
    text = `Couldn't remove ${notRemoved.name} from your account. Remove it from My devices on another device.`;
  } else if (user !== null && unregistered === 'device-limit') {
    text =
      "This device isn't in My devices: your account has as many devices as it can have.";
  }
  if (text === null) {
    return null;
  }
  return (
    <div className="note" role="status" style={NOTE}>
      {text}
    </div>
  );
}

export function MyDevices() {
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const user = useEngineState((s) => s.user);
  const selfId = useEngineState((s) => s.self.deviceId);
  const myDevices = useEngineState((s) => s.myDevices);
  const others = useMemo(
    () => myDevices.filter((d) => d.id !== selfId),
    [myDevices, selfId],
  );
  const [managing, setManaging] = useState(false);
  if (!loginAvailable) {
    return null;
  }
  const signedIn = user !== null;

  return (
    <div className="paper">
      <div className="sec-head">
        <div>
          <h2 className="sec">My devices</h2>
          <p className="sub">
            Your devices, wherever they are. They join your clipboards on their
            own.
          </p>
        </div>
        {signedIn && (
          <button
            type="button"
            className="btn btn-text btn-sm"
            onClick={() => setManaging(true)}
          >
            Manage
          </button>
        )}
      </div>
      {!signedIn && <LoginCard />}
      {signedIn && others.length === 0 && (
        <div className="empty">{NO_OTHER_DEVICES}</div>
      )}
      {signedIn && others.length > 0 && (
        <div className="devices">
          {others.map((d) => (
            <DeviceCard
              key={d.id}
              info={d.info}
              status={<AccountDeviceStatus device={d} />}
            >
              <RenameButton deviceId={d.id} name={deviceName(d.info)} />
            </DeviceCard>
          ))}
        </div>
      )}
      <AccountNote />
      {signedIn && managing && (
        <ManageDevicesDialog
          devices={others}
          onClose={() => setManaging(false)}
        />
      )}
    </div>
  );
}
