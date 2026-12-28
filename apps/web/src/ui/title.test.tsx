// @vitest-environment jsdom
import {
  Clipboard_State,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import type { MemberView } from '../client/types';
import { App } from './App';
import { EngineProvider } from './EngineContext';
import { textsIn } from '../i18n/all';
import { pageMeta } from './pageMeta';
import { createFakeEngine } from './testing/fakeEngine';
import {
  memberClipboard,
  memberView,
  ownerClipboard,
  selfMember,
} from './testing/fixtures';

/* The browser tab says who waits for this device's user (title.ts). */

const HOME = pageMeta(textsIn('en'), 'home').title;

afterEach(() => {
  cleanup();
  document.title = '';
  window.history.replaceState(null, '', '/');
});

const device = (name: string, member: object = {}, view: object = {}) =>
  memberView({
    member: {
      id: `member-${name}`,
      info: { name },
      status: Member_Status.PENDING,
      ...member,
    },
    ...view,
  });
const owned = (...members: MemberView[]) => ({
  clipboards: [ownerClipboard({ members })],
});

function renderApp(state = {}) {
  const engine = createFakeEngine(state);
  render(
    <EngineProvider engine={engine} contactEmail="hello@example.test">
      <App />
    </EngineProvider>,
  );
  return engine;
}

describe('the browser tab’s title', () => {
  test.each(['<b>x</b>', '{{count}}', '$t(header.home)', '&amp;'])(
    'shows a name as it is: %s',
    (odd) => {
      renderApp(owned(device(odd)));
      expect(document.title).toBe(`(1) ${odd} asks to join · clipboard.now`);
    },
  );

  test('names who asks to join, and goes back once nobody waits', () => {
    const engine = renderApp(owned());
    expect(document.title).toBe(HOME);
    act(() => engine.set(owned(device('Currant'))));
    expect(document.title).toBe('(1) Currant asks to join · clipboard.now');
    act(() =>
      engine.set(owned(device('Currant', { status: Member_Status.JOINED }))),
    );
    expect(document.title).toBe(HOME);
  });

  test('an accepted invite waits for Let in', () => {
    renderApp(
      owned(
        device(
          'Kiwi',
          { via: Member_Via.INVITE, status: Member_Status.JOINED },
          { awaitingLetIn: true },
        ),
      ),
    );
    expect(document.title).toBe(
      '(1) Kiwi accepted your invite · clipboard.now',
    );
  });

  test('several: how many', () => {
    renderApp(
      owned(
        device('Currant'),
        device('Mac', { via: Member_Via.ACCOUNT }, { newDevice: true }),
      ),
    );
    expect(document.title).toBe(
      '(2) 2 devices are waiting for you · clipboard.now',
    );
  });

  test('nobody it can’t answer: an open invite, a known device joining on its own, this device asking elsewhere', () => {
    renderApp({
      clipboards: [
        ownerClipboard({
          members: [
            device('Kiwi', {
              via: Member_Via.INVITE,
              status: Member_Status.INVITED,
            }),
            device('Plum', { via: Member_Via.INVITE }),
            device('Mac', { via: Member_Via.ACCOUNT }),
          ],
        }),
        memberClipboard({
          members: [selfMember({ status: Member_Status.PENDING })],
        }),
      ],
    });
    expect(document.title).toBe(HOME);
  });

  test('nobody once the clipboard closed, though a running download keeps it a while', () => {
    const members = [device('Currant')];
    const engine = renderApp(owned(...members));
    expect(document.title).toBe('(1) Currant asks to join · clipboard.now');
    act(() =>
      engine.set({
        clipboards: [
          ownerClipboard({
            clipboard: { state: Clipboard_State.CLOSED },
            members,
          }),
        ],
      }),
    );
    expect(document.title).toBe(HOME);
  });

  test('on the Contact page too, which keeps its own title otherwise', () => {
    window.history.replaceState(null, '', '/contact');
    const engine = renderApp(owned(device('Currant')));
    expect(document.title).toBe('(1) Currant asks to join · clipboard.now');
    act(() => engine.set(owned()));
    expect(document.title).toBe(pageMeta(textsIn('en'), 'contact').title);
  });
});
