import type { NearbyDevice } from '@clipboard/proto-gen';
import { useAction } from '../cards/useAction.js';
import { useEngineState } from '../EngineContext.js';
import { CREATE_DISABLED_MESSAGE } from '../messages.js';
import { CreationDisabled } from '../start/CreationDisabled.js';
import { DeviceCard, OnlineStatus } from './DeviceCard.js';
import { InviteButton } from './InviteButton.js';
import { RenameButton } from './RenameDialog.js';

/*
 * "On this network" (apps/web/CLAUDE.md; docs/devices.md, "Presence"): this
 * device's own card with Rename, then the other devices online from the
 * same public IP, each with its status and Invite. The account's own
 * devices are under "My devices" instead. With "My devices" hidden (login
 * off), it takes the whole row.
 */

const WHOLE_ROW = { gridColumn: '1 / -1' };

function NearbyCard({ device }: { device: NearbyDevice }) {
  const action = useAction();
  // Anonymous creation is off: the message with Log in, as in place of
  // anything else that would start a clipboard.
  const disabled = action.error === CREATE_DISABLED_MESSAGE;
  return (
    <DeviceCard
      info={device.info}
      status={<OnlineStatus />}
      error={action.error}
      notice={disabled && <CreationDisabled compact />}
    >
      <InviteButton device={device} action={action} />
    </DeviceCard>
  );
}

export function NearbyDevices() {
  const self = useEngineState((s) => s.self);
  const nearby = useEngineState((s) => s.nearby);
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  return (
    <div className="paper" style={loginAvailable ? undefined : WHOLE_ROW}>
      <div className="sec-head">
        <div>
          <h2 className="sec">On this network</h2>
          <p className="sub">
            Devices on the same Wi-Fi or office network. Data still travels
            encrypted.
          </p>
        </div>
      </div>
      <div className="devices">
        <DeviceCard
          self
          info={self.info}
          status={<span className="status">This device</span>}
        >
          <RenameButton deviceId={self.deviceId} name={self.name} />
        </DeviceCard>
        {nearby.map((d) => (
          <NearbyCard key={d.id} device={d} />
        ))}
      </div>
    </div>
  );
}
