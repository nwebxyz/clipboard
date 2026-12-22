import { StrictMode } from 'react';
import type { Root } from 'react-dom/client';
import {
  createApp,
  emailLinkPage,
  followPage,
  type PageEnv,
} from './bootstrap';
import type { Engine } from './client/types';
import type { AppConfig } from './config';
import { App } from './ui/App';
import { EmailLinkPage } from './ui/emailLink/EmailLinkPage';
import { EngineProvider } from './ui/EngineContext';
import { StartFailed } from './ui/StartFailed';

/** What the page starts from: its configuration and the browser's parts. */
export interface PageSetup {
  config: AppConfig;
  page: PageEnv;
}

/**
 * Starts the page in `root`: the engine for the configured API, the
 * page's life it follows, the app, and then the engine's start. The app is
 * there before the engine has started: what it's asked meanwhile (a
 * `/#CODE` link) waits for the start.
 *
 * If anything on the way fails (`setup`, or the engine's start, as when the
 * browser can't keep the device), the page says so in place of the app, and
 * the engine stops. Nothing is logged.
 *
 * An email's sign-in link (`/login/email`, with the email login) gets its
 * page in place of the app: it finishes the login there, with no engine.
 *
 * Resolves once the engine has started, or the page says it couldn't, with
 * the function that stops the engine and its following the page. The page
 * itself runs until it goes; tests stop it.
 */
export async function startPage(
  root: Root,
  setup: () => Promise<PageSetup>,
): Promise<() => void> {
  let engine: Engine | undefined;
  let unfollow: (() => void) | undefined;
  const stop = () => {
    unfollow?.();
    unfollow = undefined;
    engine?.stop();
  };
  try {
    const { config, page } = await setup();
    const finishLink = emailLinkPage(config, page);
    if (finishLink !== null) {
      const finishing = finishLink();
      // The page says when it fails: handled here, before its effect listens.
      finishing.catch(() => {});
      root.render(
        <StrictMode>
          <EmailLinkPage finishing={finishing} />
        </StrictMode>,
      );
      return stop;
    }
    const app = await createApp(config, page);
    engine = app.engine;
    unfollow = followPage(engine);
    root.render(
      <StrictMode>
        <EngineProvider
          engine={engine}
          demoLabel={app.demoLabel}
          githubUrl={config.githubUrl}
          contactEmail={config.contactEmail}
        >
          <App />
        </EngineProvider>
      </StrictMode>,
    );
    await engine.start();
  } catch {
    stop();
    root.render(
      <StrictMode>
        <StartFailed />
      </StrictMode>,
    );
  }
  return stop;
}
