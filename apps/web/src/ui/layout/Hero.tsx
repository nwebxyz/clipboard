import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { Icon } from '../icons';

/** The headline: "Online clipboard" leads, as the page's search term. */
export function Hero() {
  return (
    <div className="hero">
      <h1>
        <Rich text="hero.title" tags={{ keyword: <span className="kw" /> }} />
      </h1>
      <p>{t('hero.text')}</p>
      <span className="lock">
        <Icon name="lock" size={14} strokeWidth={2.2} />
        {t('hero.encrypted')}
      </span>
    </div>
  );
}
