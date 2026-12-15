import { Icon } from '../icons.js';

/** The headline: "Online clipboard" leads, as the page's search term. */
export function Hero() {
  return (
    <div className="hero">
      <h1>
        <span className="kw">Online clipboard</span>: send anything to any
        device
      </h1>
      <p>
        Drop files, text, secrets or your clipboard, then choose who gets them.
      </p>
      <span className="lock">
        <Icon name="lock" size={14} strokeWidth={2.2} />
        End-to-end encrypted. We can&apos;t read what you send.
      </span>
    </div>
  );
}
