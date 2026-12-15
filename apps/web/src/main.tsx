import { createRoot } from 'react-dom/client';
import { readConfig } from './config.js';
import { readDeviceInput } from './platform/deviceInput.js';
import { createIndexedDbDeviceStore } from './platform/indexedDbStore.js';
import { startPage } from './startPage.js';

/*
 * The page: its configuration from the `VITE_*` values built in (a path such
 * as `/` resolved on this page's origin), and the browser's parts: its query,
 * what it says about the device, and IndexedDB to keep the device in.
 */

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

void startPage(createRoot(rootElement), async () => ({
  config: readConfig(
    import.meta.env,
    import.meta.env.DEV ? 'dev' : 'build',
    window.location.origin,
  ),
  page: {
    search: window.location.search,
    device: await readDeviceInput(navigator),
    deviceStore: createIndexedDbDeviceStore,
  },
}));
