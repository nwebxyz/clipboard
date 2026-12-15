import { useEngine, useEngineState } from '../EngineContext.js';
import { CREATE_DISABLED_MESSAGE } from '../messages.js';

/*
 * Anonymous creation is off (create_disabled in the stream's Limits, or
 * REASON_LOGIN_REQUIRED): the message, and Log in when login is available,
 * in place of what would start a clipboard or add items. The start area
 * shows it in place of its drop zone; a card shows the compact form in
 * place of Add more or Send something back.
 */
export function CreationDisabled({ compact = false }: { compact?: boolean }) {
  const engine = useEngine();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const logIn = () => {
    // A login that doesn't finish (its pop-up closed) leaves things as they
    // were: there is nothing to show.
    engine.login().catch(() => {});
  };
  const button = loginAvailable && (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      style={compact ? { marginLeft: 'auto', flex: 'none' } : undefined}
      onClick={logIn}
    >
      Log in
    </button>
  );
  if (compact) {
    // Not in `.quick`: narrow screens hide a compact zone's quick buttons.
    return (
      <div className="drop compact">
        <p>{CREATE_DISABLED_MESSAGE}</p>
        {button}
      </div>
    );
  }
  return (
    <div className="drop">
      <p>{CREATE_DISABLED_MESSAGE}</p>
      {button && <div className="quick">{button}</div>}
    </div>
  );
}
