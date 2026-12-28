import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { useAppInfo, useEngineState } from '../EngineContext';
import { questions } from './questions';

/** The common questions (questions.ts), the first one open. */
export function Faq() {
  const login = useEngineState((s) => s.loginAvailable);
  const { githubUrl } = useAppInfo();
  return (
    <section className="faq">
      <div className="wrap" style={{ maxWidth: 860 }}>
        <div className="overline">{t('faq.overline')}</div>
        <h2>{t('faq.title')}</h2>
        {questions(t, login, githubUrl).map(({ q, a, link }, i) => (
          <details key={q} open={i === 0}>
            <summary>{q}</summary>
            <p>
              {link === undefined ? (
                a
              ) : (
                <Rich
                  text="sentencesWithParts"
                  names={{
                    first: a,
                    second: (
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {link.text}
                      </a>
                    ),
                  }}
                />
              )}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
