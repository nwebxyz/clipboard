import { useEngineState } from '../EngineContext.js';
import { Icon, type IconName } from '../icons.js';

const STEPS = [
  { title: 'Drop anything', text: "It's encrypted here, then uploaded." },
  {
    title: 'Choose who gets it',
    text: 'A nearby device, one of yours, or anyone with the code or link.',
  },
  {
    title: 'They open it on their device',
    text: 'Only they hold the key.',
  },
];

interface Feature {
  icon: IconName;
  title: string;
  text: string;
  /** A sentence added only when login is available. */
  loginText?: string;
}

const FEATURES: Feature[] = [
  {
    icon: 'lock',
    title: 'End-to-end encrypted',
    text: "Keys never leave your devices. The server only stores scrambled data it can't open.",
  },
  {
    icon: 'user',
    title: 'No account needed',
    text: 'Open the page and send.',
    loginText: 'Log in only if you want your own devices listed everywhere.',
  },
  {
    icon: 'code',
    title: 'Open source',
    text: 'Read the code, check our claims, or run your own copy on your own servers.',
  },
];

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
        <p className="lead">
          clipboard.now is an online clipboard: a quick way to move files, text,
          passwords and your clipboard between devices: yours, a
          colleague&apos;s on the same network, or anyone with a link.
          Everything is encrypted on your device before it leaves, so only the
          people you let in can read it.
        </p>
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
