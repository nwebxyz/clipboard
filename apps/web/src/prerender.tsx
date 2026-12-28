import { create } from '@bufbuild/protobuf';
import { DeviceInfoSchema } from '@clipboard/proto-gen';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { realClock } from './client/clock';
import { createEngine } from './client/engine';
import { createAnonymousLogin } from './client/login';
import type { Engine } from './client/types';
import type { AppConfig } from './config';
import { i18n } from './i18n';
import { TEXTS } from './i18n/all';
import type { Language } from './i18n/languages';
import { App } from './ui/App';
import { EngineProvider } from './ui/EngineContext';
import { type Page, PrerenderedPage } from './ui/page';
import { prerenderIn } from './ui/tabLanguage';

/*
 * A page's HTML, written by the build (site/plugin.ts, with
 * VITE_PRERENDER=true) for crawlers that run no JavaScript: the app itself, as
 * it is before its engine starts. In a browser, React draws the page again in
 * its place (src/startPage.tsx) and keeps nothing of it.
 *
 * Only the build imports this. It runs in Node, once for every visitor: no
 * browser, and nothing about who is looking.
 */

/**
 * As the page loads, the browser would run each element's transition from no
 * style to its own. And English shows only once it's known to be the visitor's
 * language (site/arrivalScript.ts). Inside `#root`, so both rules go with the
 * rest when React draws.
 */
const STILL =
  '<style>*{transition:none!important}.arriving #root{visibility:hidden}</style>';

const NOT_STARTED = 'A prerendered page starts nothing.';

/**
 * The engine a page opens with, before it starts: logged out, on a device with
 * no name yet, with login as `config` has it. It's never started.
 */
export function createStillEngine(config: AppConfig): Engine {
  const { auth } = config;
  const fail = () => {
    throw new Error(NOT_STARTED);
  };
  return createEngine({
    makeTransport: fail,
    fetch: fail,
    login: {
      ...createAnonymousLogin(),
      ...(auth.provider === 'firebase' && {
        available: true,
        providers: auth.providers,
        emailLink: auth.emailLink,
      }),
    },
    store: { load: fail, save: fail, update: fail },
    clock: realClock,
    deviceInfo: (name) => create(DeviceInfoSchema, { name }),
    makeName: fail,
    uniqueName: fail,
    imagePreview: fail,
  });
}

/** What goes inside `#root` on `page` in `language`. */
export function renderPage(
  page: Page,
  language: Language,
  config: AppConfig,
): string {
  i18n.addResourceBundle(language, 'translation', TEXTS[language]);
  prerenderIn(language);
  const html = renderToString(
    <StrictMode>
      <PrerenderedPage value={page}>
        <EngineProvider
          engine={createStillEngine(config)}
          githubUrl={config.githubUrl}
          contactEmail={config.contactEmail}
        >
          <App />
        </EngineProvider>
      </PrerenderedPage>
    </StrictMode>,
  );
  return STILL + html;
}
