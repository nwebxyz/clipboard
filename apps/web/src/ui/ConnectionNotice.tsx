import type { EngineState } from '../client/types';
import type { Message } from '../i18n/message';
import { useEngineState } from './EngineContext';
import { Icon } from './icons';
import {
  LOGIN_REFUSED_MESSAGE,
  NETWORK_BUSY_MESSAGE,
  RECONNECTING_MESSAGE,
} from './messages';

/*
 * Where the stream stands, above the clipboards band, in the cards' warning
 * box (`.timer.warn`): the network is busy (too many streams on this IP,
 * docs/devices.md, "Errors the client acts on"), or the stream is opening
 * again. Nothing while it connects or is open, and nothing once it stopped:
 * a network the API blocked says so in the start area.
 */

const MESSAGES: Partial<Record<EngineState['connection'], Message>> = {
  busy: NETWORK_BUSY_MESSAGE,
  reconnecting: RECONNECTING_MESSAGE,
};

export function ConnectionNotice() {
  const connection = useEngineState((s) => s.connection);
  const message = MESSAGES[connection];
  if (message === undefined) {
    return null;
  }
  return (
    <div className="timer warn" role="status" style={{ margin: '0 0 24px' }}>
      <Icon name="clock" size={18} stroke="var(--warn)" />
      <div className="t">{message.say()}</div>
    </div>
  );
}

/**
 * The API refused this tab's login token (`loginRefused`), in the same box:
 * the person logs out and in again. Gone once the login changes or a stream
 * connects again.
 */
export function LoginRefusedNotice() {
  const refused = useEngineState((s) => s.loginRefused && s.user !== null);
  if (!refused) {
    return null;
  }
  return (
    <div className="timer warn" role="alert" style={{ margin: '0 0 24px' }}>
      <Icon name="user" size={18} stroke="var(--warn)" />
      <div className="t">{LOGIN_REFUSED_MESSAGE.say()}</div>
    </div>
  );
}
