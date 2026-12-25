import { useAppInfo, useEngineState } from '../EngineContext';
import { questions } from './questions';

/** The common questions (questions.ts), the first one open. */
export function Faq() {
  const login = useEngineState((s) => s.loginAvailable);
  const { githubUrl } = useAppInfo();
  return (
    <section className="faq">
      <div className="wrap" style={{ maxWidth: 860 }}>
        <div className="overline">Questions</div>
        <h2>Common questions</h2>
        {questions(login, githubUrl).map(({ q, a, link }, i) => (
          <details key={q} open={i === 0}>
            <summary>{q}</summary>
            <p>
              {a}
              {link !== undefined && (
                <>
                  {' '}
                  <a href={link.href} target="_blank" rel="noopener noreferrer">
                    {link.text}
                  </a>
                </>
              )}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
