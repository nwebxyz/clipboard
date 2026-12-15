import { create } from '@bufbuild/protobuf';
import { Event_LimitsSchema } from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import type { EngineState } from '../../client/types.js';
import { AppProviders } from '../App.js';
import { EngineProvider } from '../EngineContext.js';
import { StartArea } from '../start/StartArea.js';
import { createFakeEngine } from './fakeEngine.js';

/*
 * Renders the start area inside the page's providers, as App does, with a
 * fake engine in `state`. `extra` renders next to it, inside the same
 * providers: a stand-in for a card, or a component that calls a hook.
 */
export function renderStart(
  state: Partial<EngineState> = {},
  extra?: ReactNode,
) {
  const engine = createFakeEngine(state);
  const user = userEvent.setup();
  render(
    <EngineProvider engine={engine}>
      <AppProviders>
        <StartArea />
        {extra}
      </AppProviders>
    </EngineProvider>,
  );
  return { engine, user };
}

/** The stream's limits with room for `maxClipboards` clipboards. */
export function limitsOf(maxClipboards: number) {
  return create(Event_LimitsSchema, { maxClipboards });
}

/** A bare resource_exhausted: the API rate limits the call. */
export function rateLimited() {
  return new ConnectError('Too many requests.', Code.ResourceExhausted);
}

/** What a paste or drop carries, as tests build it (jsdom has no DataTransfer). */
export function transferOf(files: File[], text = '') {
  return {
    files,
    types: [...(files.length > 0 ? ['Files'] : []), 'text/plain'],
    getData: (type: string) => (type === 'text/plain' ? text : ''),
  };
}

/** A promise a test settles when it chooses: a call still on its way. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
