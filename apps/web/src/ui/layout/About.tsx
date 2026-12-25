import { useEngineState } from '../EngineContext';
import { Icon } from '../icons';
import { FEATURES, LEAD, STEPS } from './aboutText';

/**
 * What clipboard.now is: the lead, three steps and three features. With
 * login off, nothing here is about logging in.
 */
export function About() {
  const login = useEngineState((s) => s.loginAvailable);
  return (
    <section className="about" id="about">
      <div className="wrap">
        <div className="overline">About</div>
        <h2>What is clipboard.now?</h2>
        <p className="lead">{LEAD}</p>
        <div className="steps">
          {STEPS.map((step, i) => (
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
          {FEATURES.map((f) => (
            <div className="feature" key={f.title}>
              <span className="fi">
                <Icon name={f.icon} size={22} />
              </span>
              <h3>{f.title}</h3>
              <p>
                {login && f.loginText !== undefined
                  ? `${f.text} ${f.loginText}`
                  : f.text}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
