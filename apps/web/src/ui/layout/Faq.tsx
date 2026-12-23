import { useAppInfo, useEngineState } from '../EngineContext';

/*
 * What someone new asks first: security, then cost and anonymity, then the
 * rest, with open source last. Every answer is one or two lines on desktop.
 *
 * The answers name no limit or duration: those are the server's settings, and
 * the app shows them where they apply. The privacy answers say what
 * docs/security.md says. Its one exception, for logged-in users, is too long
 * for here: the first answer links to it.
 *
 * With login off, nothing here is about logging in, accounts or paid plans.
 */

interface Question {
  q: string;
  a: string;
  link?: { text: string; href: string };
}

/** The security model (docs/security.md), on the repository's main branch. */
function securityModelUrl(githubUrl: string): string {
  return `${githubUrl.replace(/\/+$/, '')}/blob/HEAD/docs/security.md`;
}

function questions(login: boolean, githubUrl: string | undefined): Question[] {
  return [
    {
      q: 'Can clipboard.now read what I send?',
      a: "No. Everything is encrypted on your device before it leaves, and only the devices you send to hold the keys. We can't open your files, text or passwords, or even see file names.",
      ...(githubUrl !== undefined && {
        link: {
          text: 'How it works, and its limits',
          href: securityModelUrl(githubUrl),
        },
      }),
    },
    {
      q: 'What if someone else gets my code or link?',
      a: "They can only ask to join. Nothing reaches them unless you approve, and you can compare the check code on both screens to be sure it's the right person.",
    },
    {
      q: 'How long are my files kept?',
      a: 'Only while the clipboard is open. It closes when you close it, or by itself after a while, and everything in it is deleted.',
    },
    {
      q: 'Is it free?',
      a: `Yes, free to use, with no sign-up.${
        login
          ? ' Paid plans with more features will come later, alongside the free one.'
          : ''
      }`,
    },
    {
      q: 'Is it anonymous?',
      a: `Yes${
        login ? ', unless you choose to log in' : ''
      }: no name, no email. To deliver what you send, we see only which devices and IP addresses are involved, and each item's size, type and timing.`,
    },
    {
      q: `Do I need to install anything${login ? ' or log in' : ''}?`,
      a: `No, it works in the browser, for you and the person receiving.${
        login
          ? ' Log in only if you want to reach your own devices from anywhere.'
          : ''
      }`,
    },
    {
      q: 'What can I send?',
      a: `Files, images, text, and secrets such as passwords. If a file is too big, the app tells you${
        login ? "; the limit can be higher when you're logged in" : ''
      }.`,
    },
    {
      q: 'Who can see my device under "On this network"?',
      a: "Anyone on the same internet connection, such as office or café Wi-Fi. They see only its name (a random fruit), type and OS, and can't join unless you let them.",
    },
    {
      q: 'Is it open source?',
      a: 'Yes. Read the code, check our claims, or run your own copy on your own servers with Docker.',
    },
  ];
}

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
