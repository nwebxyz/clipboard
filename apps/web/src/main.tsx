import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApp, followPage } from './bootstrap.js';
import { readConfig } from './config.js';
import { readDeviceInput } from './platform/deviceInput.js';
import { createIndexedDbDeviceStore } from './platform/indexedDbStore.js';
import { App } from './ui/App.js';
import { EngineProvider } from './ui/EngineContext.js';

/*
 * The page: its configuration from the `VITE_*` values built in (a path such
 * as `/` resolved on this page's origin), the engine for that API, the page's
 * life it follows, and the app.
 */

async function main() {
  const rootElement = document.getElementById('root');
  if (!rootElement) throw new Error('Missing #root element');

  const config = readConfig(
    import.meta.env,
    import.meta.env.DEV ? 'dev' : 'build',
    window.location.origin,
  );
  const { engine, demoLabel } = await createApp(config, {
    search: window.location.search,
    device: await readDeviceInput(navigator),
    deviceStore: createIndexedDbDeviceStore,
  });
  followPage(engine);
  createRoot(rootElement).render(
    <StrictMode>
      <EngineProvider
        engine={engine}
        demoLabel={demoLabel}
        githubUrl={config.githubUrl}
        contactEmail={config.contactEmail}
      >
        <App />
      </EngineProvider>
    </StrictMode>,
  );
  await engine.start();
}

void main();
