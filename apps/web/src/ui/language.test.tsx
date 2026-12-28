// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Item_Kind, Member_Status, Member_Via } from '@clipboard/proto-gen';
import { act, cleanup, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  ApproveError,
  type ApproveErrorReason,
  type EngineState,
} from '../client/types';
import { i18n } from '../i18n';
import { LANGUAGES } from '../i18n/languages';
import en from '../i18n/locales/en.json';
import { App } from './App';
import { approveFailure } from './cards/useAction';
import { EngineProvider } from './EngineContext';
import { BUSY_MESSAGE } from './messages';
import { createFakeEngine } from './testing/fakeEngine';
import {
  itemState,
  memberClipboard,
  memberView,
  ownerClipboard,
} from './testing/fixtures';
import { rowOf } from './testing/renderCards';

/*
 * The page in another language (apps/web/CLAUDE.md, "Languages"): what's
 * already on it changes with the language, with no page load.
 */

/** English in upper case, places and tags as they are: any text left out shows. */
function shout(texts: object): object {
  return Object.fromEntries(
    Object.entries(texts).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? value.replace(/\{\{.*?\}\}|<.*?>|[^{<]+/g, (part) =>
            /^[{<]/.test(part) ? part : part.toUpperCase(),
          )
        : shout(value as object),
    ]),
  );
}

beforeEach(() => i18n.addResourceBundle('fr', 'translation', shout(en)));
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
  i18n.removeResourceBundle('fr', 'translation');
});

afterEach(cleanup);

function renderApp(state: Partial<EngineState>) {
  const engine = createFakeEngine(state);
  render(
    <EngineProvider engine={engine} contactEmail="HELLO@EXAMPLE.TEST">
      <App />
    </EngineProvider>,
  );
  return engine;
}

const pending = { status: Member_Status.PENDING };

test('an error already on the page follows the language', async () => {
  const kiwi = memberView({ member: pending, checkCode: '9HXW' });
  const engine = renderApp({
    clipboards: [ownerClipboard({ members: [kiwi] })],
  });
  const row = rowOf('Kiwi asks to join');
  engine.approve.mockRejectedValueOnce(new ApproveError('key-mismatch'));
  await userEvent.click(within(row).getByRole('button', { name: 'Approve' }));
  await within(row).findByText(/The device's key/);

  await act(() => i18n.changeLanguage('fr'));
  expect(row).toHaveTextContent('Kiwi ASKS TO JOIN');
  expect(within(row).getByRole('alert')).toHaveTextContent(
    "THE DEVICE'S KEY DOESN'T MATCH THE ONE IT COMMITTED TO.",
  );
  expect(document.title).toContain('ASKS TO JOIN');
});

/** Names, languages, systems, brands and addresses: the same in every one. */
const SAME = new RegExp(
  [
    ...['Kiwi', 'Papaya', 'Plum', 'Lychee', 'Mango', 'Work', 'MacBook'],
    ...[
      ...LANGUAGES.map((l) => l.label),
      'macOS',
      'Windows',
      'Chrome',
      'Safari',
      'Android',
      'iOS',
      'iPhone',
    ],
    ...[
      '[\\w.-]+\\.(pdf|png|mp4)',
      'clipboard\\.now',
      'localhost\\S+',
      '^clipboard$',
      '^.now$',
    ],
  ].join('|'),
  'g',
);

/** What a person can read or hear of the page. */
function wordsOnPage(): string[] {
  const words: string[] = [];
  for (const el of document.body.querySelectorAll('*')) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && el.tagName !== 'STYLE') {
        words.push(node.nodeValue ?? '');
      }
    }
    for (const name of [
      ...['aria-label', 'aria-description', 'title', 'alt', 'placeholder'],
      'data-tip',
    ]) {
      words.push(el.getAttribute(name) ?? '');
    }
  }
  return words;
}

test('no text on a busy page stays behind', async () => {
  const file = (id: string, kind: Item_Kind, mine: boolean) =>
    itemState({ mine, item: { id, kind } });
  renderApp({
    loginAvailable: true,
    clipboards: [
      ownerClipboard({
        members: [
          memberView(),
          memberView({
            member: { id: 'plum', info: { name: 'Plum' }, ...pending },
            checkCode: '9HXW',
          }),
          memberView({
            member: {
              id: 'lychee',
              info: { name: 'Lychee' },
              via: Member_Via.ACCOUNT,
              ...pending,
            },
            newDevice: true,
            checkCode: 'M3TV',
          }),
        ],
        items: [
          file('a', Item_Kind.FILE, true),
          file('b', Item_Kind.SECRET, true),
        ],
        log: [{ atMs: Date.now(), kind: 'joined', memberId: 'plum' }],
      }),
      memberClipboard({
        items: [
          file('c', Item_Kind.IMAGE, false),
          file('d', Item_Kind.SECRET, false),
        ],
      }),
    ],
  });
  await act(() => i18n.changeLanguage('fr'));
  const left = wordsOnPage()
    .map((words) => words.replace(SAME, ''))
    .filter((words) => /[a-z]{2}/.test(words));
  expect(left).toEqual([]);
});

test('every reason the owner tab won’t approve has its words', () => {
  const reasons: Record<ApproveErrorReason, string> = {
    'not-owner': 'Only the owner tab can do this.',
    'not-answered': "This tab didn't answer this request.",
    'not-waiting': "This device isn't waiting for approval.",
    'not-revealed': "The device hasn't sent its key yet.",
    'key-mismatch': "The device's key doesn't match the one it committed to.",
    rejected: 'This request was rejected.',
    'own-device': 'This is one of your devices: use Trust & accept.',
    'not-new-device': "This isn't a new device of your account.",
    'device-changed': 'This request now names another device.',
  };
  const explain = approveFailure(BUSY_MESSAGE);
  for (const [reason, words] of Object.entries(reasons)) {
    const err = new ApproveError(reason as ApproveErrorReason);
    expect(typeof explain === 'function' && explain(err)?.say()).toBe(words);
  }
});
