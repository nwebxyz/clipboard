import { t } from '../../i18n';

/*
 * The email field of an email login (a sign-in link, no password): in the
 * Log in pop-up, and on the link page when it asks for the email.
 */

/**
 * Close enough to an email address to send it a link: something, an @, and
 * a domain with a dot. Firebase checks the rest.
 */
export function isEmailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

interface EmailFieldProps {
  value: string;
  onChange(value: string): void;
  /** The id of the message that says what's wrong with it, if any. */
  errorId?: string;
}

export function EmailField({ value, onChange, errorId }: EmailFieldProps) {
  return (
    <input
      className="login-input"
      type="email"
      autoComplete="email"
      inputMode="email"
      placeholder={t('login.emailLabel')}
      aria-label={t('login.emailLabel')}
      aria-invalid={errorId !== undefined}
      aria-describedby={errorId}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
