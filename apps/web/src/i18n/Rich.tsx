import type { ReactElement, ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { i18n, t, type TextKey } from '.';

/*
 * A sentence with more than words in it: a name in bold, a size, a link.
 *
 *   "joined": "<who/> joined with the code"
 *   <Rich text="log.joined" names={{ who: <b>{name}</b> }} />
 *
 * `names` go where the text has `<who/>`, as they are: they're never read as
 * markup or as places for values, whatever a stranger named their device.
 * `tags` are elements around words that are translated (`<login>free
 * login</login>`).
 */

/** Keeps `node` out of Trans's reach: it only sees where this one goes. */
function Name({ node }: { node: ReactNode }) {
  return node;
}

export interface RichProps {
  text: TextKey;
  names?: Record<string, ReactNode>;
  tags?: Record<string, ReactElement>;
  count?: number;
}

export function Rich({ text, names = {}, tags = {}, count }: RichProps) {
  const components: Record<string, ReactElement> = { ...tags };
  for (const [place, node] of Object.entries(names)) {
    components[place] = <Name node={node} />;
  }
  return (
    <Trans
      i18n={i18n}
      t={t}
      i18nKey={text as never}
      components={components}
      count={count}
    />
  );
}
