import { t } from '../../i18n';
import { useEngineState } from '../EngineContext';
import { Icon } from '../icons';
import { features, lead, steps } from './aboutText';

/**
 * What clipboard.now is: the lead, three steps and three features. With
 * login off, nothing here is about logging in.
 */
export function About() {
  const login = useEngineState((s) => s.loginAvailable);
  return (
    <section className="about" id="about">
      <div className="wrap">
        <div className="overline">{t('about.overline')}</div>
        <h2>{t('about.title')}</h2>
        <p className="lead">{lead(t)}</p>
        <div className="steps">
          {steps(t).map((step, i) => (
            <div className="step" key={step.title}>
              <span className="n">{i + 1}</span>
              <div>
                <b>{step.title}</b>
                {step.text}
              </div>
            </div>
          ))}
        </div>
        <div className="features">
          {features(t, login).map((f) => (
            <div className="feature" key={f.title}>
              <span className="fi">
                <Icon name={f.icon} size={22} />
              </span>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
