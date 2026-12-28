import { t } from '../../i18n';
import { useLogIn } from '../dialogs/LoginDialog';
import { useEngineState } from '../EngineContext';
import { CREATE_DISABLED_MESSAGE } from '../messages';

/*
 * Anonymous creation is off (create_disabled in the stream's Limits, or
 * REASON_LOGIN_REQUIRED): the message, and Log in when login is available,
 * in place of what would start a clipboard or add items. The start area
 * shows it in place of its drop zone; a card shows the compact form in
 * place of Add more or Send something back.
 */
export function CreationDisabled({ compact = false }: { compact?: boolean }) {
  const logInAsAsked = useLogIn();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const logIn = () => {
    // One the person gives up on leaves things as they were: there is
    // nothing to show.
    logInAsAsked().catch(() => {});
  };
  const button = loginAvailable && (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      style={compact ? { marginLeft: 'auto', flex: 'none' } : undefined}
      onClick={logIn}
    >
      {t('action.logIn')}
    </button>
  );
  if (compact) {
    // Not in `.quick`: narrow screens hide a compact zone's quick buttons.
    return (
      <div className="drop compact">
        <p>{CREATE_DISABLED_MESSAGE.say()}</p>
        {button}
      </div>
    );
  }
  return (
    <div className="drop">
      <p>{CREATE_DISABLED_MESSAGE.say()}</p>
      {button && <div className="quick">{button}</div>}
    </div>
  );
}
