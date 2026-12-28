import { t, useLanguage } from '../i18n';
import './styles/home.css';
import { START_FAILED_MESSAGE } from './messages';
import { useTitle } from './page';
import { pageMeta } from './pageMeta';

/**
 * The page in place of the app when it couldn't start (`startPage`), in the
 * start area's own style, as when the API blocks the network.
 */
export function StartFailed() {
  useLanguage();
  useTitle(pageMeta(t, 'home').title);
  return (
    <div className="viewport">
      <main id="home">
        <div className="wrap">
          <div className="start">
            <div className="paper" style={{ gridColumn: '1 / -1' }}>
              <div className="drop" role="alert">
                <h3>{START_FAILED_MESSAGE.say()}</h3>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
