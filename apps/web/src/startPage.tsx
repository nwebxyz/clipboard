import { StrictMode } from 'react';
import type { Root } from 'react-dom/client';
import { createApp, followPage, type PageEnv } from './bootstrap.js';
import type { Engine } from './client/types.js';
import type { AppConfig } from './config.js';
import { App } from './ui/App.js';
import { EngineProvider } from './ui/EngineContext.js';
import { StartFailed } from './ui/StartFailed.js';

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
